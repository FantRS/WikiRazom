"use strict";
/*
 * MCP-сервер (Model Context Protocol, транспорт Streamable HTTP без потоків): POST /mcp з JSON-RPC 2.0.
 * Підключення: Authorization: Bearer <API-токен>. Для клієнтів, що вміють лише stdio, — scripts/mcp-stdio.js.
 */
const {httpErr, isObj} = require("./util");

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const P = {project: {type: "string", description: "id проєкту (з list_projects)"}};
const SHEET = {sheet: {type: "string", description: "Аркуш: id або назва; типово основний"}};
const SAFE = {
  dry_run: {type: "boolean", description: "Лише перевірити й показати, що зміниться, без запису"},
  expected_rev: {type: "integer", description: "Ревізія, яку ви читали (rev з read_diagram). Якщо схему встигли змінити — помилка conflict замість перезапису"},
  propose: {type: "boolean", description: "Не змінювати схему, а надіслати людям пропозицію на погодження"},
  summary: {type: "string", description: "Коротко: що і навіщо змінено (видно людям в історії)"}
};
const ACTION_DOC = `Список дій, виконуються по черзі й записуються разом (атомарно). Блоки можна вказувати id або точним текстом.
- {"do":"add_step","text":"…","type":"process","after":"<блок>","label":"так","before":"<блок>","zone":"<зона>","who":"Роль","status":"discuss","color":"blue","details":"…","id":"ai_1"}
- {"do":"add_decision","text":"Умова?","after":"<блок>","branches":[{"label":"так","text":"…"},{"label":"ні","to":"<наявний блок>"}]}
- {"do":"insert_between","from":"<блок>","to":"<блок>","text":"…"}
- {"do":"connect","from":"<блок>","to":"<блок>","label":"…","style":"solid|dashed|dotted","arrow":"end|both|none"}
- {"do":"disconnect","from":"…","to":"…"}
- {"do":"update","node":"<блок>","text":"…","status":"agreed","who":"…","color":"green","fields.sla":"4 год","details":null}
- {"do":"delete","nodes":["<блок>",…]}  (стрілки видаляються разом із блоком)
- {"do":"add_zone","text":"Склад","nodes":["<блок>",…]} · {"do":"move_to_zone","nodes":[…],"zone":"<зона>"}
- {"do":"layout","dir":"TB|LR"}  (перевпорядкувати аркуш)
- {"do":"text","text":"<текстовий формат або Mermaid>","mode":"merge|replace"}
Типи: process, decision, terminal, io, system, question, note, text, zone. Статуси: discuss, agreed, done, rejected. Кольори: default, blue, teal, green, amber, red, violet, grey, ink.
Нові блоки розставляються автоматично поруч із сусідами.`;
const TEXT_DOC = `Текстовий формат (один рядок — один елемент):
  zone z1 "Склад"
  node n1 terminal "Старт"
  node n2 process "Прийняти замовлення" who="Менеджер" status=agreed zone=z1 fields.sla="2 год"
  node n3 decision "Є на складі?"
  edge n1 -> n2
  edge n3 -> n4 "так" style=dashed
  delete n7 · delete edge n2 -> n5
У режимі merge згадані блоки створюються або оновлюються (лише вказані поля), решта лишається. replace — аркуш стає рівно таким, як у тексті.
Можна передати й Mermaid ("flowchart TD …", підграфи стають зонами).`;

function tools() {
  const t = (name, title, description, props, required = [], ro = false) => ({name, title, description, inputSchema: {type: "object", properties: props, required, additionalProperties: false}, annotations: {readOnlyHint: ro, destructiveHint: !ro && /delete|revert|write/.test(name), idempotentHint: ro, openWorldHint: false}});
  return [
    t("list_projects", "Проєкти", "Список доступних проєктів (id, назва, кількість блоків, коли змінено).", {}, [], true),
    t("get_guide", "Інструкція", "Повна інструкція: поля блоків і стрілок, правила якісної схеми, REST API.", {}, [], true),
    t("read_diagram", "Прочитати схему", "Схема аркуша у стислому текстовому форматі (або Mermaid/JSON) разом з ревізією rev. Читайте перед змінами й передавайте rev як expected_rev.", {...P, format: {type: "string", enum: ["text", "mermaid", "json"], description: "Типово text"}, ...SHEET, positions: {type: "boolean", description: "Додати координати й розміри"}}, ["project"], true),
    t("edit_diagram", "Змінити схему діями", ACTION_DOC, {...P, actions: {type: "array", items: {type: "object"}, description: "Дії (див. опис інструмента)"}, ...SHEET, ...SAFE}, ["project", "actions"]),
    t("write_diagram", "Записати схему текстом", TEXT_DOC, {...P, text: {type: "string"}, format: {type: "string", enum: ["text", "mermaid"]}, mode: {type: "string", enum: ["merge", "replace"], description: "Типово merge"}, layout: {type: "boolean", description: "Перевпорядкувати весь аркуш після запису"}, ...SHEET, ...SAFE}, ["project", "text"]),
    t("create_project", "Новий проєкт", "Створити проєкт; можна одразу зі схемою в текстовому форматі або Mermaid (блоки розставляться автоматично).", {name: {type: "string"}, desc: {type: "string"}, text: {type: "string", description: "Схема (текстовий формат або Mermaid), необов'язково"}, roles: {type: "array", items: {type: "string"}, description: "Ролі/відповідальні"}}, ["name"]),
    t("validate_diagram", "Перевірити схему", "Знайти проблеми: стрілки в нікуди, рішення без двох підписаних гілок, ізольовані й тупикові блоки, накладання, недосяжні кроки. Повертає total, counts (за рівнями) і до limit проблем.", {...P, ...SHEET, limit: {type: "integer", minimum: 1, maximum: 1000, description: "Скільки проблем повернути (типово 100)"}, code: {type: "string", description: "Лише проблеми з цим кодом (кілька — через кому), напр. dead_end"}, level: {type: "string", description: "Лише цей рівень: error, warning, info (кілька — через кому)"}}, ["project"], true),
    t("find_nodes", "Знайти блоки", "Пошук блоків за текстом, роллю, описом або id по всіх аркушах.", {...P, query: {type: "string"}}, ["project", "query"], true),
    t("list_comments", "Коментарі", "Коментарі проєкту з блоками, до яких вони належать.", {...P, open_only: {type: "boolean", description: "Лише невирішені"}}, ["project"], true),
    t("add_comment", "Коментувати", "Залишити коментар до блока (node) або відповідь на коментар (reply_to). Люди бачать його в панелі блока.", {...P, text: {type: "string"}, node: {type: "string", description: "id або текст блока"}, reply_to: {type: "string", description: "id коментаря"}}, ["project", "text"]),
    t("resolve_comment", "Закрити коментар", "Позначити коментар вирішеним.", {...P, comment: {type: "string"}}, ["project", "comment"]),
    t("get_changes", "Що змінилося", "Зміни проєкту після ревізії since (хто, що, коли). wait_seconds (до 25) — чекати на нові зміни, якщо їх ще немає.", {...P, since: {type: "integer", description: "rev або seq, з якого почати"}, wait_seconds: {type: "integer", minimum: 0, maximum: 25}}, ["project", "since"], true),
    t("list_changesets", "Пакети змін", "Історія змін, зроблених агентами (і прийнятих пропозицій), з можливістю відкату.", {...P}, ["project"], true),
    t("revert_changeset", "Відкотити пакет", "Повернути все, що змінив один пакет. Якщо люди вже правили ці блоки — помилка conflict; force=true перезапише їхні правки.", {...P, changeset: {type: "string"}, force: {type: "boolean"}}, ["project", "changeset"]),
    t("list_proposals", "Пропозиції", "Пропозиції змін, що чекають на рішення людей (або всі, з all=true).", {...P, all: {type: "boolean"}}, ["project"], true)
  ];
}

const HEAVY = new Set(["write_diagram", "edit_diagram", "create_project"]); // дорогі виклики (розбір, вкладка): не більше MAX_HEAVY у пакеті
const MAX_HEAVY = 2;
const BATCH_UNTIL = "2025-03-26"; // пакети JSON-RPC прибрано зі специфікації MCP 2025-06-18

function createMcp({agent, auth, docs, version, listProjects, createProject, deleteProject, log = console}) {
  const TOOLS = tools();
  /** null/undefined allowlist = no tool restriction; an array allows exactly the named tools. */
  const toolAllowed = (p, name) => !p || !Array.isArray(p.tools) || p.tools.includes(name);
  async function call(p, name, a, ctx = {}) {
    a = a || {};
    const pid = a.project;
    const common = {sheet: a.sheet, dryRun: !!a.dry_run, expectRev: a.expected_rev, propose: !!a.propose, summary: a.summary};
    switch (name) {
      case "list_projects": return {projects: listProjects(p)};
      case "get_guide": return docs();
      case "read_diagram": { const r = agent.read(p, pid, {format: a.format || "text", sheet: a.sheet, positions: a.positions}); return r.format === "json" ? r : `${r.text}${r.format === "mermaid" ? `%% rev ${r.rev}\n` : ""}`; }
      case "edit_diagram": if (!Array.isArray(a.actions)) throw httpErr(400, "actions має бути списком дій"); return agent.edit(p, pid, {actions: a.actions, ...common});
      case "write_diagram": return agent.writeText(p, pid, {text: a.text, format: a.format, mode: a.mode, layout: a.layout, ...common});
      case "create_project": {
        if (a.roles !== undefined && !Array.isArray(a.roles)) throw httpErr(400, "roles має бути списком рядків");
        if (a.text !== undefined && typeof a.text !== "string") throw httpErr(400, "text має бути рядком");
        const r = createProject(p, {name: a.name, desc: a.desc, roles: (a.roles || []).map(n => ({name: String(n)}))});
        let res = null;
        if (a.text) { try { res = agent.writeText(p, r.id, {text: a.text, layout: true, summary: "Початкова схема"}); } catch (e) { try { deleteProject(p, r.id); } catch (e2) { /* ignore */ } throw e; } }
        return {...r, rev: res ? res.rev : undefined, created: res ? res.created.length : 0, issues: res ? res.issues : []};
      }
      case "validate_diagram": return agent.check(p, pid, a.sheet, {limit: a.limit, code: a.code, level: a.level});
      case "find_nodes": return {nodes: agent.find(p, pid, a.query)};
      case "list_comments": return {comments: agent.comments(p, pid, {open: !!a.open_only})};
      case "add_comment": return agent.addComment(p, pid, {text: a.text, node: a.node, replyTo: a.reply_to});
      case "resolve_comment": return agent.addComment(p, pid, {resolve: a.comment});
      case "get_changes": {
        const since = +a.since || 0, wait = Math.max(0, Math.min(25, +a.wait_seconds || 0));
        agent.need(p, pid, false);
        if (wait && !ctx.noWait) await agent.waitChange(pid, since, wait * 1000, ctx.signal, p);
        return agent.changes(p, pid, since);
      }
      case "list_changesets": return {changesets: agent.listChangesets(p, pid)};
      case "revert_changeset": return agent.revert(p, pid, a.changeset, {force: !!a.force});
      case "list_proposals": return {proposals: agent.listProposals(p, pid, {all: !!a.all})};
      default: throw Object.assign(new Error("Невідомий інструмент: " + name), {rpc: -32602});
    }
  }

  const okId = id => id === undefined || id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
  async function one(p, msg, ctx = {}) {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || !okId(msg.id)) {
      if (msg && okId(msg.id) && (msg.result !== undefined || msg.error !== undefined)) return null; // відповідь клієнта — ігноруємо
      return {jsonrpc: "2.0", id: msg && okId(msg.id) && msg.id !== undefined ? msg.id : null, error: {code: -32600, message: "Некоректний запит JSON-RPC"}};
    }
    const isNote = msg.id === undefined;
    const ok = result => isNote ? null : {jsonrpc: "2.0", id: msg.id, result};
    const fail = (code, message, data) => isNote ? null : {jsonrpc: "2.0", id: msg.id, error: {code, message, ...(data ? {data} : {})}};
    const prm = msg.params || {};
    switch (msg.method) {
      case "initialize": {
        const v = VERSIONS.includes(prm.protocolVersion) ? prm.protocolVersion : VERSIONS[0];
        return ok({protocolVersion: v, capabilities: {tools: {listChanged: false}, resources: {listChanged: false}}, serverInfo: {name: "studio-schem", title: "Студія схем", version},
          instructions: "Студія схем — спільний редактор блок-схем. Почніть з list_projects, прочитайте схему read_diagram (запам'ятайте rev), змінюйте edit_diagram (змістовні дії) або write_diagram (текст/Mermaid) з expected_rev. Спершу можна dry_run=true. Великі чи спірні зміни надсилайте як propose=true — люди погодять. Після змін запускайте validate_diagram. Люди бачать вашу роботу на полотні наживо."});
      }
      case "notifications/initialized": case "notifications/cancelled": case "notifications/roots/list_changed": return isNote ? null : ok({});
      case "ping": return ok({});
      case "tools/list": return ok({tools: TOOLS.filter(t => toolAllowed(p, t.name))});
      case "tools/call": {
        const name = prm.name;
        if (!TOOLS.some(t => t.name === name)) return fail(-32602, "Невідомий інструмент: " + name);
        // Token allowlist (wiki): a tool missing from it is refused even if the token could otherwise act on the project.
        if (!toolAllowed(p, name)) return fail(-32602, "Інструмент " + name + " не дозволено для цього токена");
        try {
          const r = await call(p, name, prm.arguments, ctx);
          const text = typeof r === "string" ? r : JSON.stringify(r);
          return ok({content: [{type: "text", text}], ...(typeof r === "object" ? {structuredContent: r} : {}), isError: false});
        } catch (e) {
          if (e.rpc) return fail(e.rpc, e.message);
          if (!e.status) { if (log && log.error) log.error("[studio] MCP", name, e); return fail(-32603, "Внутрішня помилка сервера під час виконання інструмента"); }
          const info = {error: e.message, code: e.code || (e.status === 409 ? "conflict" : e.status === 403 ? "forbidden" : e.status === 404 ? "not_found" : "invalid"), ...(e.extra || {})};
          return ok({content: [{type: "text", text: JSON.stringify(info)}], structuredContent: info, isError: true});
        }
      }
      case "resources/list": return ok({resources: listProjects(p).map(x => ({uri: `studio://project/${x.id}`, name: x.name || x.id, title: x.name || x.id, description: `Схема «${x.name}» у текстовому форматі`, mimeType: "text/plain"}))});
      case "resources/templates/list": return ok({resourceTemplates: [{uriTemplate: "studio://project/{project}", name: "Схема проєкту", mimeType: "text/plain"}]});
      case "resources/read": {
        const m = /^studio:\/\/project\/([^/?#]+)$/.exec(String(prm.uri || ""));
        if (!m) return fail(-32602, "Невідомий ресурс");
        let pid; try { pid = decodeURIComponent(m[1]); } catch (e) { return fail(-32602, "Некоректний URI ресурсу"); }
        try { const r = agent.read(p, pid, {}); return ok({contents: [{uri: prm.uri, mimeType: "text/plain", text: r.text}]}); }
        catch (e) { if (!e.status) return fail(-32603, "Внутрішня помилка сервера"); return fail(-32002, e.message); }
      }
      case "prompts/list": return ok({prompts: []});
      default: return fail(-32601, "Метод не підтримується: " + msg.method);
    }
  }

  /** Обробити тіло POST /mcp. Повертає [status, body|null] */
  async function handle(p, body, {protocolVersion, signal} = {}) {
    if (Array.isArray(body)) {
      // пакети — лише для старих версій протоколу (без заголовка MCP-Protocol-Version клієнт вважається 2025-03-26)
      if (protocolVersion && protocolVersion > BATCH_UNTIL) return [400, {jsonrpc: "2.0", id: null, error: {code: -32600, message: `Пакети JSON-RPC не підтримуються у версії протоколу ${protocolVersion}`}}];
      if (!body.length) return [400, {jsonrpc: "2.0", id: null, error: {code: -32600, message: "Порожній пакет"}}];
      if (body.length > 50) return [400, {jsonrpc: "2.0", id: null, error: {code: -32600, message: "Не більше 50 повідомлень у пакеті"}}];
      // по черзі, і кожен виклик інструмента рахується в ліміт запитів окремо: інакше пакет множив би навантаження
      const out = []; let heavy = 0, waits = 0;
      for (const m of body) {
        const id = m && okId(m.id) && m.id !== undefined ? m.id : null;
        if (m && m.method === "tools/call") {
          if (auth && !auth.rateOk(p)) { if (m.id !== undefined) out.push({jsonrpc: "2.0", id, error: {code: -32000, message: "Забагато запитів. Зачекайте хвилину"}}); continue; }
          if (HEAVY.has(m.params && m.params.name) && ++heavy > MAX_HEAVY) { if (m.id !== undefined) out.push({jsonrpc: "2.0", id, error: {code: -32000, message: `Не більше ${MAX_HEAVY} викликів write_diagram/edit_diagram/create_project в одному пакеті`}}); continue; }
        }
        // лише одне довге очікування get_changes на пакет: інакше 50 викликів тримали б з'єднання 50 × 25 с
        const waitHere = !!(m && m.method === "tools/call" && m.params && m.params.name === "get_changes" && isObj(m.params.arguments) && +m.params.arguments.wait_seconds > 0) && ++waits === 1;
        const r = await one(p, m, {signal, noWait: !waitHere}).catch(() => ({jsonrpc: "2.0", id, error: {code: -32603, message: "Внутрішня помилка сервера"}}));
        if (r) out.push(r);
      }
      return out.length ? [200, out] : [202, null];
    }
    if (!body || typeof body !== "object") return [400, {jsonrpc: "2.0", id: null, error: {code: -32700, message: "Очікується JSON-RPC"}}];
    let r;
    try { r = await one(p, body, {signal}); } catch (e) { r = {jsonrpc: "2.0", id: okId(body.id) && body.id !== undefined ? body.id : null, error: {code: -32603, message: "Внутрішня помилка сервера"}}; }
    return r ? [200, r] : [202, null];
  }
  return {handle, tools: TOOLS};
}

module.exports = {createMcp, VERSIONS};
