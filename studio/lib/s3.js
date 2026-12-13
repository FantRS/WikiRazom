"use strict";
/* Мінімальний клієнт S3-сумісних сховищ (AWS S3, Cloudflare R2, Backblaze B2, MinIO): підпис AWS SigV4, PUT/GET/DELETE об'єкта */
const crypto = require("crypto");
const https = require("https");
const http = require("http");

const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();
const hex = b => crypto.createHash("sha256").update(b).digest("hex");
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());

function signingKey(secret, date, region, service) {
  return hmac(hmac(hmac(hmac("AWS4" + secret, date), region), service), "aws4_request");
}

/**
 * Повертає заголовки з Authorization.
 * opts: {method, url, headers, payloadHash, region, service, accessKey, secretKey, amzDate, s3}
 */
function sign(opts) {
  const u = new URL(opts.url);
  const amzDate = opts.amzDate || new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const headers = {...opts.headers, host: u.host, "x-amz-date": amzDate};
  if (opts.s3) headers["x-amz-content-sha256"] = opts.payloadHash;
  const names = Object.keys(headers).map(h => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")]));
  const canonHeaders = names.map(n => `${n}:${lower[n]}\n`).join("");
  const signedHeaders = names.join(";");
  const path = u.pathname.split("/").map(s => (opts.s3 ? enc(decodeURIComponent(s)) : enc(enc(decodeURIComponent(s))))).join("/") || "/";
  const query = [...u.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
  const canonical = [opts.method, path, query, canonHeaders, signedHeaders, opts.payloadHash].join("\n");
  const scope = `${date}/${opts.region}/${opts.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, hex(canonical)].join("\n");
  const signature = crypto.createHmac("sha256", signingKey(opts.secretKey, date, opts.region, opts.service)).update(toSign).digest("hex");
  headers.Authorization = `AWS4-HMAC-SHA256 Credential=${opts.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return {headers, signature, canonical};
}

class S3 {
  constructor(cfg) {
    this.endpoint = String(cfg.endpoint || "").replace(/\/+$/, "");
    this.bucket = cfg.bucket;
    this.region = cfg.region || "us-east-1";
    this.accessKey = cfg.accessKey;
    this.secretKey = cfg.secretKey;
    this.prefix = String(cfg.prefix || "").replace(/^\/+|\/+$/g, "");
    this.pathStyle = cfg.pathStyle !== false;
  }
  static fromEnv(env) {
    if (!env.S3_BUCKET || !env.S3_ACCESS_KEY || !env.S3_SECRET_KEY) return null;
    return new S3({endpoint: env.S3_ENDPOINT || `https://s3.${env.S3_REGION || "us-east-1"}.amazonaws.com`, bucket: env.S3_BUCKET, region: env.S3_REGION, accessKey: env.S3_ACCESS_KEY, secretKey: env.S3_SECRET_KEY, prefix: env.S3_PREFIX || "studio-schem", pathStyle: env.S3_PATH_STYLE !== "0"});
  }
  key(name) { return (this.prefix ? this.prefix + "/" : "") + name; }
  urlFor(name) {
    const k = this.key(name).split("/").map(enc).join("/");
    if (this.pathStyle) return `${this.endpoint}/${this.bucket}/${k}`;
    const u = new URL(this.endpoint); // віртуальна адресація: https://bucket.host/key
    return `${u.protocol}//${this.bucket}.${u.host}${u.pathname.replace(/\/+$/, "")}/${k}`;
  }
  request(method, name, body, extraHeaders = {}) {
    const payload = body ? Buffer.from(body) : Buffer.alloc(0);
    const url = this.urlFor(name);
    const s = sign({method, url, headers: {...extraHeaders, ...(payload.length ? {"content-length": payload.length} : {})}, payloadHash: hex(payload), region: this.region, service: "s3", accessKey: this.accessKey, secretKey: this.secretKey, s3: true});
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const mod = u.protocol === "http:" ? http : https;
      const req = mod.request({method, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, headers: s.headers, timeout: 60000}, res => {
        const chunks = [];
        res.on("data", c => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode >= 200 && res.statusCode < 300) resolve({status: res.statusCode, body: buf});
          else reject(new Error(`S3 ${method} ${res.statusCode}: ${buf.toString("utf8").slice(0, 300)}`));
        });
      });
      req.on("timeout", () => req.destroy(new Error("S3: час очікування вичерпано")));
      req.on("error", reject);
      req.end(payload);
    });
  }
  put(name, body, type) { return this.request("PUT", name, body, {"content-type": type || "application/octet-stream"}); }
  head(name) { return this.request("HEAD", name); }
  del(name) { return this.request("DELETE", name); }
}

module.exports = {S3, sign, signingKey};
