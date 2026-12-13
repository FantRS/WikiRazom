#!/usr/bin/env node
"use strict";
const {createApp, VERSION} = require("./app");

const PORT = +(process.env.PORT || 8080);
const HOST = process.env.HOST || "0.0.0.0";
const app = createApp();
let closing = false;

app.init().then(() => {
  app.server.listen(PORT, HOST, () => {
    console.log(`[studio] Студія схем v${VERSION}: http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
    console.log(`[studio] Дані: ${app.store.dir} (сховище: ${app.store.kind === "sqlite" ? "SQLite, studio.db" : "JSON-файли"})`);
    if (!app.auth.hasUsers()) console.log("[studio] Адміністратора ще немає: відкрийте сторінку в браузері й створіть його (або задайте STUDIO_PASSWORD).");
    const ai = app.ai.status();
    console.log(`[studio] Помічник ІІ: ${ai.enabled ? "увімкнено (" + ai.model + ")" : "вимкнено (" + ai.reason + ")"}`);
    if (!process.env.PUBLIC_URL) console.log("[studio] Порада: задайте PUBLIC_URL (https://ваш.домен) для посилань у дайджестах і входу через SSO.");
  });
}).catch(e => { console.error(e); process.exit(1); });

// після необробленої помилки стан процесу невизначений: закриваємо сховище й виходимо (docker / systemd перезапустять сервер)
process.on("uncaughtException", e => {
  console.error("[studio] Необроблена помилка, сервер зупиняється:", e);
  if (closing) return; closing = true;
  setTimeout(() => process.exit(1), 3000).unref();
  Promise.resolve().then(() => app.close()).catch(x => console.error("[studio] Помилка під час зупинки:", x)).then(() => process.exit(1));
});
process.on("unhandledRejection", e => console.error("[studio] Необроблене відхилення:", e));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  if (closing) return; closing = true;
  console.log("[studio] Зупиняю сервер…");
  app.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
});
