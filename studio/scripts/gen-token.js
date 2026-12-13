#!/usr/bin/env node
// Генерує токен для змінної API_TOKENS (постійний, з правами редактора).
// Токени з обмеженнями (лише читання, окремі проєкти, ліміт запитів) створюйте в Налаштуваннях → API-токени.
const t = "sk_studio_" + require("crypto").randomBytes(24).toString("base64url");
console.log(t);
