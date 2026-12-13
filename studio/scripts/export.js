#!/usr/bin/env node
// Знімок бази у JSON-файл: node scripts/export.js [файл]
// Працює і з SQLite (studio.db), і зі старим db.json. Сервер можна не зупиняти (SQLite у режимі WAL).
// Повний експорт проєктів для імпорту в інший сервер — Налаштування → «Імпорт і відновлення».
const fs = require("fs"), path = require("path");
const dir = path.resolve(process.env.DATA_DIR || path.join(__dirname, "..", "data"));
if (!fs.existsSync(path.join(dir, "studio.db")) && !fs.existsSync(path.join(dir, "db.json"))) { console.error("У " + dir + " немає бази. Задайте DATA_DIR, якщо дані лежать деінде."); process.exit(1); }
const {openStore, JsonStore} = require("../lib/store");
// JSON-сховище читається без стискання журналу: сервер може працювати паралельно
const store = fs.existsSync(path.join(dir, "studio.db")) ? openStore(dir, null, {STORE: "sqlite"}) : new JsonStore(dir, null, {readOnly: true});
const out = process.argv[2] || `studio-db-${new Date().toISOString().slice(0, 10)}.json`;
fs.writeFileSync(out, JSON.stringify(store.snapshot()));
if (store.kind === "sqlite") store.db.close();
console.log("Збережено:", path.resolve(out), `(${store.kind})`);
