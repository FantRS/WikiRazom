"use strict";
/* Вкладення: поле node при збереженні проходить ту саму перевірку id, що й інші шляхи Студії */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {Files} = require("../lib/files");

// Мінімальна заглушка сховища: проєкт існує, вкладень ще немає, записи зберігаються в пам'яті
function fakeStore() {
  const docs = new Map();
  return {
    docs,
    get: (col, id) => (col === "projects" ? (id === "p1" ? {id} : undefined) : docs.get(`${col}/${id}`)?.data),
    list: col => [...docs.entries()].filter(([k]) => k.startsWith(col + "/")).map(([k, v]) => ({id: k.slice(col.length + 1), data: v.data})),
    set: (col, id, data) => docs.set(`${col}/${id}`, {data}),
    delete: (col, id) => docs.delete(`${col}/${id}`),
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wrz-files-node-"));
  const store = fakeStore();
  const files = new Files(dir, store, {});
  return {files, store, dir, cleanup: () => fs.rmSync(dir, {recursive: true, force: true})};
}

const TXT = Buffer.from("hello");
const save = (files, node) => files.save("p1", TXT, {name: "a.txt", type: "text/plain", node, by: null});

for (const bad of ["../x", "a/b", "a\\b", "..", "x".repeat(300), "__proto__", "bad id with spaces"]) {
  test(`save refuses node ${JSON.stringify(bad.length > 40 ? bad.slice(0, 20) + "…(" + bad.length + ")" : bad)} with 400`, async () => {
    const t = setup();
    try {
      await assert.rejects(save(t.files, bad), err => err.status === 400);
      assert.equal(t.store.docs.size, 0, "nothing is written to the store");
    } finally { t.cleanup(); }
  });
}

test("save accepts a normal node id and stores it", async () => {
  const t = setup();
  try {
    const meta = await save(t.files, "block-1_a.b");
    assert.equal(meta.node, "block-1_a.b");
    assert.equal(t.store.docs.size, 1);
  } finally { t.cleanup(); }
});

test("save allows an absent or empty node and stores null", async () => {
  const t = setup();
  try {
    assert.equal((await save(t.files, undefined)).node, null);
    assert.equal((await save(t.files, "")).node, null);
  } finally { t.cleanup(); }
});

// Лише зображення йдуть inline; PDF і решта типів — Content-Disposition: attachment (як у wiki)
const SAMPLES = {
  "image/png": Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]),
  "image/jpeg": Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]),
  "image/gif": Buffer.from("GIF89a....", "latin1"),
  "image/webp": Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]),
  "application/pdf": Buffer.from("%PDF-1.4\n%%EOF\n"),
  "text/plain": Buffer.from("hello"),
  "text/csv": Buffer.from("a,b\n1,2\n"),
  "application/zip": Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]),
};

for (const [type, buf] of Object.entries(SAMPLES)) {
  test(`read sends ${type} inline only for images (${type.startsWith("image/") ? "inline" : "attachment"})`, async () => {
    const t = setup();
    try {
      const meta = await t.files.save("p1", buf, {name: "f", type, node: null, by: null});
      assert.equal(t.files.read("p1", meta.id).inline, type.startsWith("image/"));
    } finally { t.cleanup(); }
  });
}
