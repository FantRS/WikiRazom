/**
 * Demo seed. Idempotent per entity: every admin, space, page, grant, agent and proposal is looked up first and created only
 * when missing, so an interrupted run is completed by the next one. Existing rows are never changed (no password reset,
 * no edits). When everything is present it prints a note and exits.
 *   npm run seed -w server
 * Admin password: SEED_ADMIN_PASSWORD, used when the admin account is created now. Without it, the demo default is used only
 * on a fresh database outside production (NODE_ENV=production refuses, and so does a database that already has users).
 * Agent tokens are printed once, for agents created in this run; they are not stored.
 */
import { mkdirSync } from "node:fs";
import { hashPassword } from "./auth.js";
import type { Services } from "./contract.js";
import { type Db, newId, openDb } from "./db.js";
import { normalizeEmail } from "./identity.js";
import { createServices } from "./services.js";
import type { Actor } from "./types.js";

const ADMIN_EMAIL = "admin@wikirazom.local";
const ADMIN_NAME = "Адміністратор";
/** Public demo password: only for a fresh local demo database, see ensureAdmin. */
const DEFAULT_ADMIN_PASSWORD = "admin12345";
const MCP_URL = `http://localhost:${process.env.PORT ?? 3000}/mcp`;

interface PageSpec {
    title: string;
    content: string;
    tags?: string[];
    reviewIntervalDays?: number;
    draft?: boolean;
    children?: PageSpec[];
}

/** Written by the author agent, so it is created as that agent (see seed()). */
const AUTHOR_DRAFT: PageSpec = {
    title: "Чернетка: FAQ для нових клієнтів",
    content: "# FAQ для нових клієнтів\n\nЩо входить у базовий пакет підтримки. Текст очікує перевірки.",
    tags: ["faq", "клієнти"],
    draft: true,
};

const INSTRUCTIONS: PageSpec[] = [
    {
        title: "Онбординг нового співробітника",
        tags: ["onboarding", "hr"],
        content: `# Онбординг нового співробітника

Цей розділ допоможе перші два тижні почуватися впевнено. Починайте з першого дня й переходьте по підсторінках.

Коротко: отримати обліковий запис, пройти знайомство з командою, налаштувати робоче місце.`,
        children: [
            {
                title: "Перший день",
                tags: ["onboarding"],
                content: `# Перший день

1. Зустріч з керівником: цілі на місяць і очікування.
2. Отримання ноутбука та картки доступу в офіс.
3. Знайомство з командою в робочому чаті.

Питання можна ставити в канал #новачки без жодного збентеження.`,
            },
            {
                title: "Доступи й облікові записи",
                tags: ["onboarding", "безпека"],
                content: `# Доступи й облікові записи

Облікові записи створює адміністратор. Пошта, месенджер і вікі мають однаковий логін.

Якщо доступу бракує, напишіть керівникові проєкту: він подає запит на доступ до потрібного простору.`,
            },
            {
                title: "Перший тиждень",
                tags: ["onboarding"],
                content: `# Перший тиждень

- Пройти курс безпеки (близько 40 хвилин).
- Прочитати інструкції щодо CRM і звітності.
- Зробити перше невелике завдання разом з ментором.`,
            },
        ],
    },
    {
        title: "Як оформити відпустку",
        tags: ["hr", "відпустка"],
        reviewIntervalDays: 30,
        content: `# Як оформити відпустку

1. Подайте заяву на відпустку через форму в HR-системі не пізніше ніж за 14 днів.
2. Погодьте дати з керівником.
3. Після погодження HR внесе відпустку в графік.

Лікарняні оформлюються окремо: повідомте HR в день, коли захворіли.`,
    },
    {
        title: "Робота з CRM",
        tags: ["crm", "процеси"],
        reviewIntervalDays: 30,
        content: `# Робота з CRM

Усі угоди ведуться в CRM. Угода без оновлення понад два тижні вважається застарілою і потрапляє у звіт менеджера.

Розділи:
- Створення угоди
- Закриття угоди`,
        children: [
            {
                title: "Створення угоди",
                tags: ["crm"],
                content: `# Створення угоди

Заповніть назву угоди, компанію-клієнта, очікувану суму та етап. Прикріпіть листування, якщо воно є.`,
            },
            {
                title: "Закриття угоди",
                tags: ["crm"],
                content: `# Закриття угоди

Угоду закриваємо у статусі «Виграно» або «Програно» з коротким коментарем причини. Для «Виграно» додайте посилання на підписаний договір.`,
            },
        ],
    },
    {
        title: "Політика паролів",
        tags: ["безпека"],
        reviewIntervalDays: 30,
        content: `# Політика паролів

- Щонайменше 12 символів.
- Унікальний пароль для кожного сервісу, менеджер паролів обов'язковий.
- Двофакторна автентифікація для пошти та CRM.

Паролі ніколи не пересилаються в чатах чи вікі.`,
    },
    {
        title: "Звітність і дедлайни",
        tags: ["фінанси", "процеси"],
        content: `# Звітність і дедлайни

Щомісячний звіт подається до 5 числа. Фінансовий звіт узгоджується з бухгалтерією до 8 числа.

Календар дедлайнів ведеться в спільному календарі команди.`,
    },
];

const TEAM_PAGES: PageSpec[] = [
    {
        title: "Команда розробки",
        tags: ["команда"],
        content: `# Команда розробки

Склад команди, зони відповідальності та ритуали: щоденний стендап о 10:00, ретроспектива щопʼятниці.`,
        children: [
            {
                title: "Проєкт WikiRazom",
                tags: ["проєкт"],
                content: `# Проєкт WikiRazom

Telegram-онбординг і вікі для внутрішніх інструкцій. Репозиторій тримає серверну частину, веб-клієнт і MCP-доступ для агентів.`,
            },
        ],
    },
    {
        title: "Продуктова команда",
        tags: ["команда"],
        content: `# Продуктова команда

Продакт-менеджери відповідають за пріоритети в матриці RICE. Рішення фіксуються на сторінках проєктів.`,
    },
];

const CONFIDENTIAL_PAGE = {
    title: "Фінансові плани на 2026 рік",
    content: `# Фінансові плани на 2026 рік

Чернетка бюджету. Доступ лише для адміністраторів.`,
};

/** PGlite does not create its data directory; make sure it exists on a fresh checkout. */
function ensurePgliteDir(): void {
    const dir = process.env.PGLITE_DIR ?? "./data/pglite";
    if (!process.env.DATABASE_URL && dir !== "memory") mkdirSync(dir, { recursive: true });
}

async function main(): Promise<void> {
    ensurePgliteDir();
    const db = await openDb();
    try {
        await seed(db);
    } finally {
        await db.close();
    }
}

async function seed(db: Db): Promise<void> {
    const suppliedPassword = process.env.SEED_ADMIN_PASSWORD || null;
    const svc = createServices(db);
    const { admin, created: adminCreated, shownPassword } = await ensureAdmin(db, suppliedPassword);
    let changed = adminCreated;
    const note = (created: boolean) => {
        changed ||= created;
    };

    // Spaces and the everyone-group read access.
    const instr = await ensureSpace(db, svc, admin, "instr", { name: "Інструкції", icon: "book", description: "Як працювати в компанії: процеси, доступи, HR" });
    const drafts = await ensureSpace(db, svc, admin, "drafts", { name: "Чернетки агентів", icon: "robot", description: "Тексти, які агенти підготували або запропонували; перед публікацією їх перевіряють люди" });
    const teams = await ensureSpace(db, svc, admin, "teams", { name: "Команди й проєкти", icon: "users", description: "Склад команд і поточні проєкти" });
    const conf = await ensureSpace(db, svc, admin, "conf", { name: "Конфіденційне", icon: "lock", description: "Лише для адміністраторів" });
    for (const space of [instr, teams]) {
        note(await ensureGrant(db, svc, admin, { resourceType: "space", resourceId: space.id, principalType: "group", principalId: "everyone", level: "read" }));
    }
    for (const space of [instr, drafts, teams, conf]) note(space.created);

    // Pages. Staleness is produced by backdating one page after creation, and only when this run creates that page.
    const instrPages = await ensureTree(db, svc, admin, instr.id, null, INSTRUCTIONS);
    const teamPages = await ensureTree(db, svc, admin, teams.id, null, TEAM_PAGES);
    const confPages = await ensureTree(db, svc, admin, conf.id, null, [{ ...CONFIDENTIAL_PAGE, tags: ["фінанси"] }]);
    for (const entry of [...instrPages, ...teamPages, ...confPages]) note(entry.created);

    const vacation = instrPages.find((p) => p.title === "Як оформити відпустку");
    if (vacation?.created) {
        await db.query("UPDATE pages SET updated_at = now() - interval '90 days' WHERE id = $1", [vacation.id]);
    }

    // Agents with scoped grants. A token's maxLevel caps what the agent can do at all; tokens are shown once, on creation.
    const reference = await ensureAgent(db, svc, admin, "Довідник", "Відповідає на питання за інструкціями");
    const author = await ensureAgent(db, svc, admin, "Автор", "Готує чернетки й пропонує зміни до інструкцій");
    const reviewer = await ensureAgent(db, svc, admin, "Перевіряльник", "Перевіряє інструкції та залишає коментарі");
    for (const agent of [reference, author, reviewer]) note(agent.created);

    note(await ensureGrant(db, svc, admin, { resourceType: "space", resourceId: instr.id, principalType: "agent", principalId: reference.id, level: "read" }));
    note(await ensureGrant(db, svc, admin, { resourceType: "space", resourceId: instr.id, principalType: "agent", principalId: author.id, level: "propose" }));
    note(await ensureGrant(db, svc, admin, { resourceType: "space", resourceId: drafts.id, principalType: "agent", principalId: author.id, level: "edit" }));
    note(await ensureGrant(db, svc, admin, { resourceType: "space", resourceId: instr.id, principalType: "agent", principalId: reviewer.id, level: "comment" }));
    note(await ensureGrant(db, svc, admin, { resourceType: "space", resourceId: teams.id, principalType: "agent", principalId: reviewer.id, level: "read" }));

    const issued: { label: string; token: string }[] = [];
    if (reference.created) issued.push({ label: "Довідник", token: await issueToken(svc, admin, reference.id, "read", "Довідник: читання") });
    if (author.created) issued.push({ label: "Автор", token: await issueToken(svc, admin, author.id, "edit", "Автор: чернетки та пропозиції") });
    if (reviewer.created) issued.push({ label: "Перевіряльник", token: await issueToken(svc, admin, reviewer.id, "comment", "Перевіряльник: коментарі") });

    // One open proposal from the author agent, so the review queue is not empty on first start, and the author's draft.
    // The author acts with its grants only (no token cap): this is the seed, run by the operator with database access.
    const authorActor: Actor = { type: "agent", id: author.id, name: "Автор", token: null };
    if (vacation) {
        const hasProposal = await db.one("SELECT 1 AS ok FROM proposals WHERE page_id = $1 AND author_type = 'agent' AND author_id = $2 AND status = 'open'", [
            vacation.id,
            author.id,
        ]);
        if (!hasProposal) {
            const vacationPage = await svc.getPage(admin, vacation.id);
            await svc.createProposal(authorActor, {
                kind: "edit",
                pageId: vacationPage.id,
                baseVersion: vacationPage.version,
                contentMd: `${vacationPage.contentMd}\n\nФорма заявки: посилання з HR-системи, розділ «Відпустки».`,
                rationale: "Додано, де знайти форму заявки",
            });
            changed = true;
        }
    }
    note((await ensureTree(db, svc, authorActor, drafts.id, null, [AUTHOR_DRAFT]))[0].created);

    if (!changed) {
        console.log("У базі вже є користувачі, засів пропущено.");
        return;
    }
    printSummary({ adminCreated, email: normalizeEmail(ADMIN_EMAIL), password: shownPassword, issued });
}

interface Ensured {
    id: string;
    created: boolean;
}

/**
 * The seeded admin account: created when missing, never changed when present (its password is not reset).
 * Without SEED_ADMIN_PASSWORD, the demo default is used only on a fresh database outside production. The Docker image runs
 * with NODE_ENV=production and refuses; so does any database that already has users. Nothing is written before this check.
 * shownPassword is the password to print: null when the operator supplied it, so it is not echoed into logs.
 */
async function ensureAdmin(db: Db, suppliedPassword: string | null): Promise<{ admin: Actor; created: boolean; shownPassword: string | null }> {
    const email = normalizeEmail(ADMIN_EMAIL);
    const row = await db.one<{ id: string; name: string; is_admin: boolean }>("SELECT id, name, is_admin FROM users WHERE email = $1", [email]);
    if (row) {
        if (!row.is_admin) throw new Error(`Обліковий запис ${email} існує, але не є адміністратором`);
        return { admin: { type: "user", id: row.id, name: row.name, email, isAdmin: true }, created: false, shownPassword: null };
    }
    let password = suppliedPassword;
    if (!password) {
        if (process.env.NODE_ENV === "production") {
            throw new Error("У продакшені (NODE_ENV=production) адміністратора створюють лише з паролем: задайте SEED_ADMIN_PASSWORD і запустіть засів знову");
        }
        if (await db.one<{ ok: number }>("SELECT 1 AS ok FROM users LIMIT 1")) {
            throw new Error(`Обліковий запис ${email} відсутній, але користувачі в базі вже є: задайте SEED_ADMIN_PASSWORD, щоб створити адміністратора з власним паролем`);
        }
        password = DEFAULT_ADMIN_PASSWORD;
    }
    const id = newId();
    await db.query("INSERT INTO users (id, email, name, password_hash, is_admin) VALUES ($1, $2, $3, $4, TRUE)", [
        id,
        email,
        ADMIN_NAME,
        await hashPassword(password),
    ]);
    return { admin: { type: "user", id, name: ADMIN_NAME, email, isAdmin: true }, created: true, shownPassword: suppliedPassword ? null : password };
}

async function ensureSpace(
    db: Db,
    svc: Services,
    admin: Actor,
    key: string,
    fields: { name: string; icon: string; description: string },
): Promise<Ensured> {
    const existing = await db.one<{ id: string }>("SELECT id FROM spaces WHERE lower(key) = lower($1)", [key]);
    if (existing) return { id: existing.id, created: false };
    const space = await svc.createSpace(admin, { key, ...fields });
    return { id: space.id, created: true };
}

async function ensureAgent(db: Db, svc: Services, admin: Actor, name: string, description: string): Promise<Ensured> {
    const existing = await db.one<{ id: string }>("SELECT id FROM agents WHERE lower(name) = lower($1)", [name]);
    if (existing) return { id: existing.id, created: false };
    const agent = await svc.createAgent(admin, { name, description });
    return { id: agent.id, created: true };
}

interface GrantSpec {
    resourceType: "space" | "page";
    resourceId: string;
    principalType: "user" | "agent" | "group";
    principalId: string;
    level: "read" | "comment" | "propose" | "edit";
}

/** Sets a grant unless the same level is already in place. Returns true when a grant was written. */
async function ensureGrant(db: Db, svc: Services, admin: Actor, g: GrantSpec): Promise<boolean> {
    const row = await db.one<{ level: string }>(
        "SELECT level FROM grants WHERE resource_type = $1 AND resource_id = $2 AND principal_type = $3 AND principal_id = $4",
        [g.resourceType, g.resourceId, g.principalType, g.principalId],
    );
    if (row?.level === g.level) return false;
    await svc.setGrant(admin, g);
    return true;
}

interface TreeEntry {
    title: string;
    id: string;
    created: boolean;
}

/** Creates the missing pages depth-first (a page is found by space, parent and title). Returns every page of the tree. */
async function ensureTree(db: Db, svc: Services, actor: Actor, spaceId: string, parentId: string | null, specs: PageSpec[]): Promise<TreeEntry[]> {
    const out: TreeEntry[] = [];
    for (const spec of specs) {
        const found = await db.one<{ id: string }>(
            "SELECT id FROM pages WHERE space_id = $1 AND parent_id IS NOT DISTINCT FROM $2 AND title = $3 AND deleted_at IS NULL ORDER BY created_at LIMIT 1",
            [spaceId, parentId, spec.title],
        );
        const page = found
            ? { id: found.id, created: false }
            : {
                  id: (
                      await svc.createPage(actor, {
                          spaceId,
                          parentId,
                          title: spec.title,
                          contentMd: spec.content,
                          tags: spec.tags ?? [],
                          reviewIntervalDays: spec.reviewIntervalDays ?? null,
                          status: spec.draft ? "draft" : "published",
                          message: "Початкове наповнення",
                      })
                  ).id,
                  created: true,
              };
        out.push({ title: spec.title, ...page });
        if (spec.children?.length) out.push(...(await ensureTree(db, svc, actor, spaceId, page.id, spec.children)));
    }
    return out;
}

async function issueToken(
    svc: Services,
    admin: Actor,
    agentId: string,
    maxLevel: "read" | "comment" | "propose" | "edit",
    name: string,
): Promise<string> {
    const { token } = await svc.createToken(admin, agentId, { name, maxLevel, spaceIds: null, pageIds: null, tools: null });
    return token;
}

function printSummary(v: { adminCreated: boolean; email: string; password: string | null; issued: { label: string; token: string }[] }): void {
    const line = (name: string, token: string) =>
        `  ${name}:\n    claude mcp add --transport http wikirazom ${MCP_URL} --header "Authorization: Bearer ${token}"`;
    const lines = ["", "Засів створено."];
    if (!v.adminCreated) lines.push(`Адміністратор ${v.email} уже існував: пароль не змінено.`);
    else if (v.password === null) lines.push(`Вхід адміністратора: ${v.email} (пароль із SEED_ADMIN_PASSWORD).`);
    else lines.push(`Вхід адміністратора: ${v.email} / ${v.password}`, "Це типовий демо-пароль: не відкривайте сервер для інших, доки його не змінено.");
    if (v.issued.length) {
        lines.push("", "Токени агентів (показуються один раз, збережіть їх зараз):");
        for (const t of v.issued) lines.push(line(t.label, t.token));
    }
    lines.push("");
    console.log(lines.join("\n"));
}

main().catch((err) => {
    console.error("Засів не вдався:", err);
    process.exit(1);
});
