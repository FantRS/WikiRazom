"use strict";
/* Вкладення блоків: файли лежать на диску, метадані — у колекції projects/{pid}/files */
const fs = require("fs");
const path = require("path");
const {httpErr, uid, now, SEG} = require("./util");

const MAX_FILE = +(process.env.FILE_MAX_MB || 25) * 1024 * 1024;
// тип → перевірка сигнатури файлу
const TYPES = {
  "image/png": b => b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/jpeg": b => b[0] === 0xff && b[1] === 0xd8,
  "image/gif": b => b.slice(0, 3).toString() === "GIF",
  "image/webp": b => b.slice(0, 4).toString() === "RIFF" && b.slice(8, 12).toString() === "WEBP",
  "application/pdf": b => b.slice(0, 5).toString() === "%PDF-",
  "text/plain": () => true,
  "text/csv": () => true,
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": b => b.slice(0, 2).toString() === "PK",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": b => b.slice(0, 2).toString() === "PK",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": b => b.slice(0, 2).toString() === "PK",
  "application/zip": b => b.slice(0, 2).toString() === "PK"
};
/* Відкриваються в браузері тільки зображення. PDF — завантаження, як у wiki (server/src/attachments.ts): вбудований переглядач PDF
   не сумісний із sandbox CSP, а без нього PDF з'являвся б в origin wiki без обмежень */
const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

class Files {
  constructor(dir, store, env = process.env) {
    this.dir = path.join(dir, "files");
    this.store = store;
    this.quota = (+env.FILE_QUOTA_MB || 500) * 1024 * 1024; // сума вкладень одного проєкту
    this.diskOk = () => {}; // перевірка вільного місця (задає сервер)
    fs.mkdirSync(this.dir, {recursive: true});
  }
  pathOf(pid, fid) {
    if (!SEG.test(pid) || !SEG.test(fid)) throw httpErr(400, "Некоректний шлях");
    return path.join(this.dir, pid, fid);
  }
  async save(pid, buf, {name, type, node, by}) {
    if (!Object.hasOwn(TYPES, type)) throw httpErr(415, "Цей тип файлу не підтримується. Дозволено: зображення, PDF, TXT, CSV, DOCX, XLSX, PPTX, ZIP");
    if (!buf.length) throw httpErr(400, "Порожній файл");
    if (buf.length > MAX_FILE) throw httpErr(413, `Файл більший за ${MAX_FILE / 1048576} МБ`);
    if (!TYPES[type](buf)) throw httpErr(415, "Вміст файлу не відповідає його типу");
    // node потрапляє в базу як є, тому перевіряємо той самий id-рядок, що й скрізь у Студії (SEG); порожнє значення дозволене
    if (node && (typeof node !== "string" || !SEG.test(node))) throw httpErr(400, "Некоректний id блоку для вкладення");
    if (!this.store.get("projects", pid)) throw httpErr(404, "Проєкт не знайдено");
    this.checkQuota(pid, buf.length); this.diskOk();
    const fid = uid("f", 8);
    fs.mkdirSync(path.join(this.dir, pid), {recursive: true});
    fs.writeFileSync(this.pathOf(pid, fid), buf, {mode: 0o600});
    const meta = {name: String(name || "файл").slice(0, 200), type, size: buf.length, node: node || null, by: by || null, at: now()};
    this.store.set(`projects/${pid}/files`, fid, meta);
    return {id: fid, ...meta};
  }
  /** Вкладення з імпорту (експорт версії claude.ai): перевіряємо так само, як і при звичайному завантаженні */
  importFile(pid, fid, buf, {name, type, node, at}) {
    if (!SEG.test(pid) || !SEG.test(fid) || !Object.hasOwn(TYPES, type) || !buf.length || buf.length > MAX_FILE || !TYPES[type](buf)) return false;
    if (!this.store.get("projects", pid)) return false;
    this.checkQuota(pid, buf.length, fid); this.diskOk();
    fs.mkdirSync(path.join(this.dir, pid), {recursive: true});
    fs.writeFileSync(this.pathOf(pid, fid), buf, {mode: 0o600});
    this.store.set(`projects/${pid}/files`, fid, {name: String(name || "файл").slice(0, 200), type, size: buf.length, node: typeof node === "string" && SEG.test(node) ? node : null, by: null, at: +at || now()});
    return true;
  }
  /** Скільки байтів вкладень у проєкті (за описами в базі) */
  used(pid, except) { let n = 0; for (const d of this.store.list(`projects/${pid}/files`)) if (d.id !== except) n += +d.data.size || 0; return n; }
  checkQuota(pid, add, except) { if (this.used(pid, except) + add > this.quota) throw httpErr(413, `Перевищено квоту вкладень проєкту (${Math.round(this.quota / 1048576)} МБ)`, "quota"); }
  read(pid, fid) {
    const meta = this.store.get(`projects/${pid}/files`, fid);
    if (!meta) throw httpErr(404, "Файл не знайдено");
    const p = this.pathOf(pid, fid);
    if (!fs.existsSync(p)) throw httpErr(404, "Файл не знайдено");
    return {meta, stream: () => fs.createReadStream(p), inline: INLINE.has(meta.type)};
  }
  remove(pid, fid) {
    try { fs.unlinkSync(this.pathOf(pid, fid)); } catch (e) { /* ignore */ }
    this.store.delete(`projects/${pid}/files`, fid);
  }
  purgeProject(pid) {
    if (!SEG.test(pid)) return;
    fs.rmSync(path.join(this.dir, pid), {recursive: true, force: true});
  }
  /** Після відновлення з копії: файли без опису в базі (завантажені після копії) переносяться в files-orphaned/,
      а звідти повертаються ті, чий опис знову є (відновили новішу копію). Не видаляємо одразу: відкат відновлення не має губити файли.
      У files-orphaned/ файли лежать 30 днів */
  reconcile() {
    const q = path.join(path.dirname(this.dir), "files-orphaned"), ls = d => { try { return fs.readdirSync(d); } catch (e) { return []; } };
    let moved = 0, back = 0;
    for (const pid of ls(this.dir)) for (const fid of ls(path.join(this.dir, pid))) {
      if (SEG.test(pid) && SEG.test(fid) && this.store.get(`projects/${pid}/files`, fid)) continue;
      try { fs.mkdirSync(path.join(q, pid), {recursive: true}); fs.renameSync(path.join(this.dir, pid, fid), path.join(q, pid, fid)); moved++; } catch (e) { /* ignore */ }
    }
    const old = Date.now() - 30 * 864e5;
    for (const pid of ls(q)) {
      for (const fid of ls(path.join(q, pid))) {
        const f = path.join(q, pid, fid);
        try {
          if (SEG.test(pid) && SEG.test(fid) && this.store.get(`projects/${pid}/files`, fid) && !fs.existsSync(path.join(this.dir, pid, fid))) { fs.mkdirSync(path.join(this.dir, pid), {recursive: true}); fs.renameSync(f, path.join(this.dir, pid, fid)); back++; }
          else if (fs.statSync(f).mtimeMs < old) fs.unlinkSync(f);
        } catch (e) { /* ignore */ }
      }
      if (!ls(path.join(q, pid)).length) try { fs.rmdirSync(path.join(q, pid)); } catch (e) { /* ignore */ }
    }
    for (const pid of ls(this.dir)) if (!ls(path.join(this.dir, pid)).length) try { fs.rmdirSync(path.join(this.dir, pid)); } catch (e) { /* ignore */ }
    return {moved, back};
  }
  /** Каскад: якщо документ вкладення видалили через API — прибрати файл із диска */
  onDocDeleted(col, id) {
    const m = /^projects\/([^/]+)\/files$/.exec(col);
    if (m) { try { fs.unlinkSync(this.pathOf(m[1], id)); } catch (e) { /* ignore */ } }
  }
}

module.exports = {Files, TYPES, MAX_FILE};
