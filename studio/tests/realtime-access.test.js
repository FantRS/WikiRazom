"use strict";
/* Присутність після відкликання доступу до проєкту: відкликаний клієнт не має місця в кімнаті, його стан не ходить до інших,
   а чужий стан не ходить до нього. Перевіряємо обидва режими: автономна студія (auth.refresh) і WikiRazom (auth.revalidate). */
const test = require("node:test");
const assert = require("node:assert/strict");
const {EventEmitter} = require("events");
const {Hub} = require("../lib/realtime");

const ROOM = "p-p1";
const settle = (ms = 30) => new Promise(r => setTimeout(r, ms));

/** Права в пам'яті: користувач → проєкти, до яких має доступ. Тест змінює їх так, як адмін у студії. */
function setup({wiki}) {
  const grants = new Map([["A", ["p1", "p2"]], ["B", ["p1"]]]);
  const access = id => new Set(grants.get(id) || []);
  const auth = {
    hasAccess: (p, pid) => p.role === "admin" || p.access === "all" || (p.access instanceof Set && p.access.has(pid)),
    can: () => true,
    templateVisible: () => true,
    refresh: p => ({...p, access: access(p.id)}), // автономна студія: права беруться з бази
  };
  if (wiki) auth.revalidate = async p => ({...p, access: access(p.id)}); // WikiRazom: права беруться з wiki
  const store = Object.assign(new EventEmitter(), {seq: 0});
  const hub = new Hub(store, auth);
  const principal = id => ({kind: "user", id, name: id, role: "editor", access: access(id), rev: 0});
  const flush = async () => { hub.flushRooms(); await settle(); };
  return {hub, grants, principal, flush};
}

/** Потік (як GET /api/stream): збирає сирі кадри, щоб перевірити, що саме отримав клієнт */
function stream(hub, principal) {
  const s = {frames: []};
  s.res = {writableLength: 0, writeHead() {}, end() {}, write(chunk) { s.frames.push(String(chunk)); return true; }};
  s.principal = principal;
  s.cid = hub.connect(new EventEmitter(), s.res, principal);
  return s;
}

/** Події з кадрів потоку; кадри можуть злипатися в один запис, тому ріжемо за порожнім рядком */
function events(frames) {
  return frames.join("").split("\n\n").flatMap(block => {
    const m = /^event: (\S+)\ndata: (.*)$/s.exec(block);
    return m ? [{event: m[1], data: JSON.parse(m[2])}] : [];
  });
}
const presenceSince = (s, from = 0) => events(s.frames.slice(from)).filter(e => e.event === "presence");
const peersOf = ev => ev.data.peers.map(x => x.peer);

for (const wiki of [false, true]) {
  const mode = wiki ? " (режим wiki)" : " (автономна студія)";

  test("відкликаний доступ: запит присутності відхиляється, місце в кімнаті звільняється" + mode, async () => {
    const h = setup({wiki});
    try {
      const a = stream(h.hub, h.principal("A")), b = stream(h.hub, h.principal("B"));
      h.hub.joinRoom(a.cid, a.principal, ROOM);
      h.hub.joinRoom(b.cid, b.principal, ROOM);
      h.hub.setPresence(a.cid, a.principal, {x: 1});
      h.hub.setPresence(b.cid, b.principal, {x: 2});
      await h.flush();
      assert.ok(peersOf(presenceSince(b).at(-1)).includes(a.cid), "до відкликання A видно в кімнаті");

      // доступ до P1 відкликано, але потік A ще пам'ятає його: запит на присутність має бути відхилений
      h.grants.set("A", ["p2"]);
      const markA = a.frames.length, markB = b.frames.length;
      assert.throws(() => h.hub.setPresence(a.cid, h.principal("A"), {x: 9, summon: "2026-10-20"}), e => e.status === 403);
      assert.equal(h.hub.clients.get(a.cid).room, null, "місце в кімнаті звільнено");

      await h.flush();
      const toB = presenceSince(b, markB);
      assert.ok(toB.length > 0, "учасник B отримав оновлену присутність");
      assert.ok(toB.every(ev => !peersOf(ev).includes(a.cid)), "присутність відкликаного не ходить до учасників");
      assert.equal(presenceSince(a, markA).length, 0, "відкликаний клієнт не отримує присутність проєкту");
    } finally {
      h.hub.close(); clearTimeout(h.hub.flushTimer);
    }
  });

  test("фонова перевірка прибирає відкликаного з кімнати: присутність не ходить до нього і від нього" + mode, async () => {
    const h = setup({wiki});
    try {
      const a = stream(h.hub, h.principal("A")), b = stream(h.hub, h.principal("B"));
      h.hub.joinRoom(a.cid, a.principal, ROOM);
      h.hub.joinRoom(b.cid, b.principal, ROOM);
      h.hub.setPresence(a.cid, a.principal, {x: 1});
      h.hub.setPresence(b.cid, b.principal, {x: 2});
      await h.flush();

      h.grants.set("A", ["p2"]);
      const markA = a.frames.length, markB = b.frames.length;
      h.hub.recheck(); // адмін змінив доступ: студія перевіряє відкриті потоки
      await settle();
      await h.flush();

      assert.equal(h.hub.clients.get(a.cid).room, null, "A вийшов з кімнати");
      assert.ok(h.hub.clients.get(b.cid).room === ROOM, "B лишився в кімнаті");
      const toB = presenceSince(b, markB);
      assert.ok(toB.length > 0, "учасник B отримав оновлену присутність");
      assert.ok(toB.every(ev => !peersOf(ev).includes(a.cid)), "присутність відкликаного не ходить до учасників");
      assert.equal(presenceSince(a, markA).length, 0, "відкликаний клієнт не отримує присутність проєкту");
      assert.ok(events(a.frames.slice(markA)).some(e => e.event === "access"), "клієнт отримав access і перечитає права");
    } finally {
      h.hub.close(); clearTimeout(h.hub.flushTimer);
    }
  });

  test("повторний вхід до кімнати відкликаного проєкту відхиляється" + mode, async () => {
    const h = setup({wiki});
    try {
      const a = stream(h.hub, h.principal("A"));
      h.grants.set("A", ["p2"]);
      assert.throws(() => h.hub.joinRoom(a.cid, h.principal("A"), ROOM), e => e.status === 403);
      assert.equal(h.hub.clients.get(a.cid).room, null);
    } finally {
      h.hub.close(); clearTimeout(h.hub.flushTimer);
    }
  });
}
