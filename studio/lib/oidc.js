"use strict";
/*
 * Вхід через OpenID Connect (Google за замовчуванням). Потік «authorization code + PKCE».
 * Змінні: OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, PUBLIC_URL (для адреси повернення), OIDC_ISSUER (за замовчуванням Google),
 *         OIDC_ALLOWED_DOMAIN (лише пошта з цього домену), OIDC_DEFAULT_ROLE (viewer|editor, за замовчуванням viewer), OIDC_NAME.
 * id_token отримується напряму від token-endpoint по TLS, тому за специфікацією (§3.1.3.7) підпис окремо не перевіряється;
 * перевіряються iss, aud, exp, nonce і email_verified.
 */
const crypto = require("crypto");
const https = require("https");
const http = require("http");
const {httpErr} = require("./util");

function fetchJson(url, {method = "GET", body, headers = {}} = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const buf = body ? Buffer.from(body) : null;
    const req = (u.protocol === "http:" ? http : https).request({method, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, headers: {...headers, ...(buf ? {"content-length": buf.length} : {})}, timeout: 15000}, res => {
      const chunks = []; res.on("data", c => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (res.statusCode >= 300) return reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 200)}`));
        try { resolve(JSON.parse(text)); } catch (e) { reject(new Error("Некоректна відповідь провайдера")); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("час очікування вичерпано")));
    req.on("error", reject);
    req.end(buf);
  });
}
const b64u = b => Buffer.from(b).toString("base64url");

class OIDC {
  constructor(env = process.env) {
    this.clientId = env.OIDC_CLIENT_ID || "";
    this.secret = env.OIDC_CLIENT_SECRET || "";
    this.issuer = (env.OIDC_ISSUER || "https://accounts.google.com").replace(/\/+$/, "");
    this.publicUrl = (env.PUBLIC_URL || "").replace(/\/+$/, "");
    this.domain = (env.OIDC_ALLOWED_DOMAIN || "").toLowerCase();
    this.role = ["viewer", "editor"].includes(env.OIDC_DEFAULT_ROLE) ? env.OIDC_DEFAULT_ROLE : "viewer";
    this.title = env.OIDC_NAME || (this.issuer.includes("google") ? "Google" : "SSO");
    this.states = new Map();
    this.meta = null;
  }
  enabled() { return !!(this.clientId && this.secret && this.publicUrl); }
  redirectUri() { return this.publicUrl + "/api/auth/oidc/callback"; }
  async discover() {
    if (!this.meta) this.meta = await fetchJson(this.issuer + "/.well-known/openid-configuration");
    return this.meta;
  }
  async start(bind) {
    if (!this.enabled()) throw httpErr(404, "Вхід через SSO не налаштовано");
    const meta = await this.discover();
    const state = crypto.randomBytes(16).toString("hex"), nonce = crypto.randomBytes(16).toString("hex"), verifier = crypto.randomBytes(32).toString("base64url");
    for (const [k, v] of this.states) if (v.exp < Date.now()) this.states.delete(k);
    if (this.states.size >= 1000) this.states.delete(this.states.keys().next().value);
    this.states.set(state, {nonce, verifier, bind: bind || null, exp: Date.now() + 10 * 60e3});
    const q = new URLSearchParams({response_type: "code", client_id: this.clientId, redirect_uri: this.redirectUri(), scope: "openid email profile", state, nonce, code_challenge: b64u(crypto.createHash("sha256").update(verifier).digest()), code_challenge_method: "S256"});
    if (this.domain) q.set("hd", this.domain);
    return meta.authorization_endpoint + (meta.authorization_endpoint.includes("?") ? "&" : "?") + q;
  }
  /** Повертає {email, name} після успішної перевірки. cookieVal — значення cookie studio_oidc з браузера, що почав вхід:
      без нього чуже посилання повернення (login CSRF) увійшло б у браузері жертви під обліковим записом нападника */
  async callback(code, state, cookieVal) {
    const st = this.states.get(state);
    if (!st || st.exp < Date.now()) throw httpErr(400, "Сесія входу застаріла. Спробуйте ще раз");
    const got = crypto.createHash("sha256").update(String(cookieVal || "")).digest("hex");
    if (!st.bind || !cookieVal || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(st.bind))) throw httpErr(400, "Вхід почато в іншому браузері або вкладці. Почніть вхід ще раз");
    this.states.delete(state);
    const meta = await this.discover();
    let tok;
    try {
      tok = await fetchJson(meta.token_endpoint, {method: "POST", headers: {"content-type": "application/x-www-form-urlencoded"}, body: new URLSearchParams({grant_type: "authorization_code", code, redirect_uri: this.redirectUri(), client_id: this.clientId, client_secret: this.secret, code_verifier: st.verifier}).toString()});
    } catch (e) { throw httpErr(502, "Провайдер входу відхилив код: " + e.message); }
    let claims;
    try { claims = JSON.parse(Buffer.from(String(tok.id_token).split(".")[1], "base64url").toString("utf8")); } catch (e) { throw httpErr(502, "Некоректний id_token"); }
    if (claims.iss !== meta.issuer && claims.iss !== this.issuer) throw httpErr(403, "Невірний видавець токена");
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(this.clientId)) throw httpErr(403, "Токен призначений іншому застосунку");
    if (!claims.exp || claims.exp * 1000 < Date.now()) throw httpErr(403, "Токен протермінований");
    if (claims.nonce !== st.nonce) throw httpErr(403, "Невірний nonce");
    const email = String(claims.email || "").toLowerCase();
    if (!email || !(claims.email_verified === true || claims.email_verified === "true")) throw httpErr(403, "Пошта не підтверджена провайдером");
    if (this.domain && !email.endsWith("@" + this.domain)) throw httpErr(403, `Вхід дозволено лише для пошти @${this.domain}`);
    return {email, name: claims.name || email.split("@")[0]};
  }
}

module.exports = {OIDC};
