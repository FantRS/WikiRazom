/**
 * Confluence import into this wiki's database (docs/import-confluence.md, "Running it"):
 *   CONFLUENCE_USER=… CONFLUENCE_PASSWORD=… npm run import:confluence -w server -- \
 *     --url https://confluence.example.com --as admin@example.com --space DOCS [--dry-run --out ./preview]
 * Credentials come only from the environment: CONFLUENCE_USER with CONFLUENCE_PASSWORD (Basic; a Cloud API token goes in
 * CONFLUENCE_PASSWORD) or CONFLUENCE_TOKEN (Bearer, a Data Center personal access token). They are never printed.
 * With PGlite the server must be stopped, as for setup and backup: one process per data directory.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { type Db, openDb } from "../src/db.js";
import { normalizeEmail } from "../src/identity.js";
import { type ConfluenceAuth, ConfluenceClient } from "../src/import/confluence/client.js";
import { importConfluence, type ImportSelection, type ImportSummary, type PagePreview, type PageReport } from "../src/import/confluence/run.js";
import { createServices } from "../src/services.js";
import { claimPidFile, dataDirFromEnv, removePidFile, usesPgliteFiles } from "../src/stop-channel.js";
import type { Actor } from "../src/types.js";

const USAGE = `Використання: npm run import:confluence -w server -- --url <адреса Confluence> --as <email адміністратора>
  --space KEY ...         імпортувати простори повністю
  --pages FILE            лише сторінки з файлу (id по одному в рядку) та їхні предки
  --cql "..."             сторінки, які повертає CQL-запит, та їхні предки
  --target KEY=key ...    ключ простору у вікі (типово ключ Confluence без недозволених символів)
  --dry-run               прочитати й перетворити, нічого не записувати
  --out DIR               з --dry-run: перетворені сторінки як файли Markdown
  --report FILE           звіт JSON Lines, рядок на сторінку
  --source-note           на початку сторінки примітка з посиланням на оригінал
  --recreate-deleted      створити знову сторінки, видалені у вікі після попереднього імпорту
  --concurrency N         одночасних запитів до Confluence (типово 4)
Доступ: CONFLUENCE_USER і CONFLUENCE_PASSWORD (або API-токен Cloud) чи CONFLUENCE_TOKEN (персональний токен Data Center).`;

class UsageError extends Error {}

const parse = () =>
    parseArgs({
    options: {
        url: { type: "string" },
        as: { type: "string" },
        space: { type: "string", multiple: true },
        pages: { type: "string" },
        cql: { type: "string" },
        target: { type: "string", multiple: true },
        "dry-run": { type: "boolean" },
        out: { type: "string" },
        report: { type: "string" },
        "source-note": { type: "boolean" },
        "recreate-deleted": { type: "boolean" },
        concurrency: { type: "string" },
        help: { type: "boolean", short: "h" },
    },
}).values;

type Args = ReturnType<typeof parse>;

function selection(args: Args): ImportSelection {
    const pageIds = args.pages ? readFileSync(args.pages, "utf8").split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [];
    const select = { spaces: args.space ?? [], pageIds, cql: args.cql };
    if (!select.spaces.length && !pageIds.length && !select.cql) throw new UsageError("Вкажіть що імпортувати: --space, --pages або --cql");
    return select;
}

function targets(args: Args): Record<string, string> {
    return Object.fromEntries(
        (args.target ?? []).map((pair) => {
            const [from, to] = pair.split("=");
            if (!from || !to) throw new UsageError(`--target очікує KEY=key, отримано «${pair}»`);
            return [from, to];
        }),
    );
}

function auth(env: NodeJS.ProcessEnv): ConfluenceAuth | undefined {
    if (env.CONFLUENCE_TOKEN) return { kind: "bearer", token: env.CONFLUENCE_TOKEN };
    if (env.CONFLUENCE_USER) return { kind: "basic", user: env.CONFLUENCE_USER, password: env.CONFLUENCE_PASSWORD ?? "" };
    return undefined;
}

/** The workspace admin the import writes as. */
async function adminActor(db: Db, email: string): Promise<Actor> {
    const row = await db.one<{ id: string; name: string; email: string; is_admin: boolean; disabled: boolean }>(
        "SELECT id, name, email, is_admin, disabled FROM users WHERE email = $1",
        [normalizeEmail(email)],
    );
    if (!row || row.disabled) throw new UsageError(`Активного користувача ${email} немає`);
    if (!row.is_admin) throw new UsageError(`${email} не адміністратор робочого простору`);
    return { type: "user", id: row.id, name: row.name, email: row.email, isAdmin: true };
}

/** A title as a file or folder name on any system: never "." or "..", never a reserved Windows device name. */
function fileName(title: string): string {
    const name = title.replace(/[\\/:*?"<>|\p{Cc}]/gu, "_").trim().slice(0, 100);
    if (!name || /^\.+$/.test(name)) return "_";
    return /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name) ? `_${name}` : name;
}

function writePreview(out: string, preview: PagePreview): void {
    const file = join(out, fileName(preview.space), ...preview.path.map(fileName)) + ".md";
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, preview.markdown);
}

function progress(report: PageReport): void {
    const files = report.attachments.refused.length ? `, файлів не прийнято: ${report.attachments.refused.length}` : "";
    const warnings = report.warnings.length ? `, попереджень: ${report.warnings.length}` : "";
    console.error(`${report.action.padEnd(17)} ${report.space}: ${report.title}${report.moved ? " (переміщено)" : ""}${files}${warnings}${report.error ? ` — ${report.error}` : ""}`);
}

function printSummary(summary: ImportSummary): void {
    const counts = (record: Record<string, number>) => Object.entries(record).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(", ") || "немає";
    console.log(`Сторінки: ${counts(summary.pages)}`);
    console.log(`Попередження: ${counts(summary.warnings)}`);
    console.log(`Файли не прийнято: ${counts(summary.refusedFiles)}`);
    if (summary.unknownUsers.length) console.log(`Невідомі користувачі: ${summary.unknownUsers.join(", ")}`);
}

async function main(): Promise<void> {
    let args: Args;
    try {
        args = parse();
    } catch (error) {
        throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    if (args.help) return void console.log(USAGE);
    const envFile = new URL("../.env", import.meta.url);
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    if (!args.url || !args.as) throw new UsageError("Потрібні --url і --as");
    if (args.out && !args["dry-run"]) throw new UsageError("--out працює лише з --dry-run");
    const select = selection(args);
    const client = new ConfluenceClient({ baseUrl: args.url, auth: auth(process.env), concurrency: args.concurrency ? Number(args.concurrency) : undefined });

    // Opened before the data directory is taken: a bad path fails here, with nothing to release.
    const report = args.report ? openSync(args.report, "w") : undefined;
    const dataDir = dataDirFromEnv();
    const claimed = usesPgliteFiles();
    if (claimed) claimPidFile(dataDir, { pid: process.pid, port: 0, startedAt: new Date().toISOString() });
    let db: Db | undefined;
    try {
        db = await openDb();
        const summary = await importConfluence({
            client,
            db,
            services: createServices(db),
            actor: await adminActor(db, args.as),
            select,
            targets: targets(args),
            dryRun: args["dry-run"],
            sourceNote: args["source-note"],
            recreateDeleted: args["recreate-deleted"],
            onPage: (page) => {
                progress(page);
                if (report !== undefined) writeSync(report, `${JSON.stringify(page)}\n`);
            },
            onPreview: args.out ? (preview) => writePreview(args.out!, preview) : undefined,
        });
        printSummary(summary);
        if (summary.pages.failed) process.exitCode = 1;
    } finally {
        if (report !== undefined) closeSync(report);
        try {
            await db?.close();
        } finally {
            if (claimed) removePidFile(dataDir);
        }
    }
}

// Only ever run as a script: no import guard, which a symlinked path or a drive-letter case would defeat.
main().catch((error: unknown) => {
    console.error(error instanceof UsageError ? `${error.message}\n\n${USAGE}` : `Імпорт не вдався: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
});
