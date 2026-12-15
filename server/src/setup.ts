/** First-run setup for one team. No HTTP registration and no demo content. */
import { z } from "zod";
import { settingsFor } from "./settings/store.js";
import { badRequest, conflict } from "./types.js";
import { normalizeMarkdown } from "./markdown.js";
import { existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hashPassword } from "./auth.js";
import { type Db, newId, openDb } from "./db.js";
import { normalizeEmail } from "./identity.js";
import { indexPage } from "./search/store.js";
import { claimPidFile, dataDirFromEnv, removePidFile, usesPgliteFiles } from "./stop-channel.js";

export const setupOptions = z.object({
    workspaceName: z.string().trim().min(1).max(80),
    spaceName: z.string().trim().min(1).max(100),
    language: z.enum(["uk", "en"]),
    colorScheme: z.enum(["auto", "light", "dark"]),
    density: z.enum(["comfortable", "compact"]),
    attachmentsEnabled: z.boolean(),
    commentsEnabled: z.boolean(),
}).strict();
export interface SetupInput { options?: z.infer<typeof setupOptions>; email: string; name: string; password: string }
export interface SetupResult { email: string; spaceKey: string; spaceName: string; pageTitle: string }

const MIN_PASSWORD_LENGTH = 16;
const SETUP_LOCK = 727_001_002;
const GUIDE = `Натисніть **Редагувати** та заповніть шаблон унизу. Щоб зберегти цей зразок, створіть окрему сторінку в просторі «Команда».

## 1. Оберіть процес
Згадайте, що ви часто пояснюєте новачкам. Наприклад, як передати зміну чи оформити замовлення.

## 2. Запишіть кроки
Для кожного кроку вкажіть відповідального, потрібну дію та очікуваний результат. Додайте посилання на форми й системи.

## 3. Перевірте з виконавцем
Додайте колегу в розділі **Адміністрування → Користувачі**. Надайте йому право читати простір через меню доступу. Попросіть виконати завдання за інструкцією й уточніть незрозумілі кроки.

## 4. Призначте власника й перегляд
Вкажіть, хто оновлює інструкцію, і переглядайте її після зміни процесу.

## Чернетка
- Мета:
- Відповідальний:
- Кроки:
- Посилання та матеріали:
- Власник інструкції:
- Дата наступного перегляду:
`;

function validate(input: SetupInput): SetupInput {
    const email = normalizeEmail(input.email);
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest("Вкажіть коректну адресу електронної пошти.");
    const name = input.name.trim().normalize("NFC");
    if (!name || name.length > 160) throw badRequest("Ім’я не може бути порожнім і має вміщатися у 160 символів.");
    if (input.password.length > 512) throw badRequest("Пароль задовгий. Максимум 512 символів.");
    if (input.password.trim().length < MIN_PASSWORD_LENGTH) throw badRequest(`Пароль має містити щонайменше ${MIN_PASSWORD_LENGTH} символів.`);
    return { email, name, password: input.password, options: setupOptions.optional().parse(input.options) };
}

/** All initial records commit together; the transaction lock makes two simultaneous setup attempts serialize. */
export async function initializeTeam(db: Db, raw: SetupInput): Promise<SetupResult> {
    const input = validate(raw);
    const passwordHash = await hashPassword(input.password);
    const content = await normalizeMarkdown(GUIDE);
    const userId = newId(), spaceId = newId(), pageId = newId();
    const result = await db.tx(async (tx) => {
        await tx.query("SELECT pg_advisory_xact_lock($1)", [SETUP_LOCK]);
        if (!(await needsSetup(tx))) throw conflict("Початкове налаштування доступне лише для порожньої бази.");
        const actorId = userId;
        const spaceKey = "team", spaceName = input.options?.spaceName ?? "Команда", pageTitle = "Створіть першу інструкцію";
        await tx.query("INSERT INTO users (id,email,name,password_hash,is_admin) VALUES ($1,$2,$3,$4,TRUE)", [userId,input.email,input.name,passwordHash]);
        if (input.options) {
            const o = input.options;
            const values = {
                "general.workspaceName": o.workspaceName, "general.language": o.language,
                "appearance.colorScheme": o.colorScheme, "appearance.density": o.density,
                "content.attachmentsEnabled": o.attachmentsEnabled, "content.commentsEnabled": o.commentsEnabled,
            };
            for (const [key,value] of Object.entries(values)) {
                await tx.query("INSERT INTO settings (key,value,updated_at,updated_by) VALUES ($1,$2::jsonb,now(),$3) ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_at=now(),updated_by=excluded.updated_by",[key,JSON.stringify(value),userId]);
            }
        }
        await tx.query("INSERT INTO spaces (id,key,name,description,icon,created_by) VALUES ($1,$2,$3,$4,$5,$6)", [spaceId,spaceKey,spaceName,"Знання й робочі інструкції команди","📘",userId]);
        await tx.query(
            `INSERT INTO pages (id,space_id,title,content_md,version,position,status,owner_id,tags,created_by_type,created_by_id,updated_by_type,updated_by_id)
             VALUES ($1,$2,$3,$4,1,0,'published',$5,'[]'::jsonb,'user',$5,'user',$5)`, [pageId,spaceId,pageTitle,content,userId],
        );
        await tx.query("UPDATE spaces SET pinned_page_ids = $1::jsonb WHERE id = $2", [JSON.stringify([pageId]), spaceId]);
        await indexPage(tx, pageId, pageTitle, content, []);
        await tx.query("UPDATE pages SET search_indexed_at = updated_at WHERE id = $1", [pageId]);
        await tx.query("INSERT INTO revisions (id,page_id,version,title,content_md,message,actor_type,actor_id) VALUES ($1,$2,1,$3,$4,$5,'user',$6)", [newId(),pageId,pageTitle,content,"Створено під час початкового налаштування",actorId]);
        await tx.query("INSERT INTO audit_log (actor_type,actor_id,action,resource_type,resource_id,detail) VALUES ('user',$1,'setup.complete','space',$2,$3::jsonb)", [userId,spaceId,JSON.stringify({key:spaceKey})]);
        return { email: input.email, spaceKey, spaceName, pageTitle };
    });
    if (input.options) await settingsFor(db).reload();
    return result;
}

export async function needsSetup(db: Db): Promise<boolean> {
    const found = await db.one("SELECT 1 WHERE EXISTS (SELECT FROM users) OR EXISTS (SELECT FROM spaces) OR EXISTS (SELECT FROM pages) OR EXISTS (SELECT FROM agents)");
    return !found;
}

async function main(): Promise<void> {
    const envFile = new URL("../.env", import.meta.url);
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    const dir = process.env.PGLITE_DIR ?? "./data/pglite";
    if (!process.env.DATABASE_URL && dir !== "memory") mkdirSync(dir, { recursive: true });
    const dataDir = dataDirFromEnv();
    let claimed = false;
    if (usesPgliteFiles()) { claimPidFile(dataDir, { pid: process.pid, port: 0, startedAt: new Date().toISOString() }); claimed = true; }
    let db: Db | undefined;
    try {
        db = await openDb();
        const email = process.env.WIKIRAZOM_ADMIN_EMAIL ?? "";
        const name = process.env.WIKIRAZOM_ADMIN_NAME ?? "";
        const password = process.env.WIKIRAZOM_ADMIN_PASSWORD ?? "";
        if (!email || !name || !password) throw new Error("Потрібні WIKIRAZOM_ADMIN_EMAIL, WIKIRAZOM_ADMIN_NAME та WIKIRAZOM_ADMIN_PASSWORD. Для локального старту відкрийте сторінку входу.");
        const input = { email, name, password };
        const result = await initializeTeam(db, input);
        console.log(`Початкове налаштування завершено. Адміністратор: ${result.email}. Простір «${result.spaceName}», сторінка «${result.pageTitle}».`);
    } finally {
        try { await db?.close(); } finally { if (claimed) removePidFile(dataDir); }
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    main().catch((err: unknown) => { console.error("Не вдалося виконати початкове налаштування:", err instanceof Error ? err.message : "невідома помилка"); process.exitCode = 1; });
}
