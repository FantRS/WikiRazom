"use strict";
/* Мінімальний SMTP-клієнт для дайджестів: TLS (порт 465), STARTTLS (587) або без шифрування (лише для локальних тестів) */
const net = require("net");
const tls = require("tls");

function encodeHeader(s) { return /^[\x20-\x7e]*$/.test(s) ? s : "=?UTF-8?B?" + Buffer.from(s, "utf8").toString("base64") + "?="; }

function buildMessage({from, to, subject, text, html}) {
  const boundary = "b" + Date.now().toString(36) + Math.random().toString(36).slice(2);
  const b64 = s => Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
  const head = [`From: ${from}`, `To: ${to.join(", ")}`, `Subject: ${encodeHeader(subject)}`, "MIME-Version: 1.0", `Date: ${new Date().toUTCString()}`, `Message-ID: <${boundary}@studio>`];
  if (html) {
    return head.concat([`Content-Type: multipart/alternative; boundary="${boundary}"`, "", `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(text), `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(html), `--${boundary}--`, ""]).join("\r\n");
  }
  return head.concat(["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(text), ""]).join("\r\n");
}

/** cfg: {host, port, secure:'tls'|'starttls'|'none', user, pass, from} */
function sendMail(cfg, {to, subject, text, html}) {
  const recipients = Array.isArray(to) ? to : String(to).split(",").map(s => s.trim()).filter(Boolean);
  const from = cfg.from || cfg.user;
  const fromAddr = (from.match(/<([^>]+)>/) || [null, from])[1];
  const message = buildMessage({from, to: recipients, subject, text, html}).replace(/(^|\r\n)\./g, "$1..");
  return new Promise((resolve, reject) => {
    let sock, buf = "", waiting = null, done = false;
    const fail = e => { if (!done) { done = true; try { sock && sock.destroy(); } catch (x) { /* ignore */ } reject(e); } };
    const timer = setTimeout(() => fail(new Error("SMTP: час очікування вичерпано")), 30000);
    const check = () => {
      // повна відповідь закінчується рядком «NNN␠…»
      const lines = buf.split("\r\n");
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3} /.test(lines[i]) && waiting) { const w = waiting; waiting = null; const text2 = lines.slice(0, i + 1).join("\n"); buf = lines.slice(i + 1).join("\r\n"); w(+lines[i].slice(0, 3), text2); return; }
      }
    };
    const onData = d => { buf += d.toString("utf8"); check(); };
    const expect = () => new Promise(r => { waiting = (code, t) => r({code, t}); check(); });
    const cmd = async (line, ok) => {
      const p = expect(); sock.write(line + "\r\n");
      const r = await p;
      if (!ok.includes(r.code)) throw new Error(`SMTP ${r.code}: ${r.t.slice(0, 200)}`);
      return r;
    };
    const run = async () => {
      let r = await expect(); if (r.code !== 220) throw new Error("SMTP: сервер не привітався");
      await cmd("EHLO studio", [250]);
      if (cfg.secure === "starttls") {
        await cmd("STARTTLS", [220]);
        sock.removeListener("data", onData);
        sock = tls.connect({socket: sock, servername: cfg.host}); sock.on("data", onData); sock.on("error", fail);
        await new Promise(res => sock.once("secureConnect", res));
        await cmd("EHLO studio", [250]);
      }
      if (cfg.user) {
        await cmd("AUTH LOGIN", [334]);
        await cmd(Buffer.from(cfg.user).toString("base64"), [334]);
        await cmd(Buffer.from(cfg.pass || "").toString("base64"), [235]);
      }
      await cmd(`MAIL FROM:<${fromAddr}>`, [250]);
      for (const rcpt of recipients) await cmd(`RCPT TO:<${rcpt}>`, [250, 251]);
      await cmd("DATA", [354]);
      const p = expect(); sock.write(message + "\r\n.\r\n"); r = await p;
      if (r.code !== 250) throw new Error(`SMTP ${r.code}: ${r.t.slice(0, 200)}`);
      try { await cmd("QUIT", [221]); } catch (e) { /* ignore */ }
    };
    const start = () => run().then(() => { done = true; clearTimeout(timer); sock.end(); resolve(); }, e => { clearTimeout(timer); fail(e); });
    if (cfg.secure === "tls") { sock = tls.connect({host: cfg.host, port: cfg.port || 465, servername: cfg.host}, start); }
    else { sock = net.connect({host: cfg.host, port: cfg.port || (cfg.secure === "starttls" ? 587 : 25)}, start); }
    sock.on("data", onData); sock.on("error", fail);
  });
}

module.exports = {sendMail, buildMessage};
