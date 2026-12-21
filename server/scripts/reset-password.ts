/**
 * A new password for a workspace administrator who cannot sign in, set from the server's console:
 *   npm run reset-password -w server -- --email admin@example.com
 *   docker compose run --rm --no-deps -T server node --import tsx server/scripts/reset-password.ts --email admin@example.com
 * The password is WIKIRAZOM_ADMIN_PASSWORD when it is set; otherwise a random one is printed once. The password rules
 * of the workspace apply, and every session of the account ends, as when an administrator changes it in the wiki.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { createServices } from "../src/services.js";
import { adminActor, withToolDb } from "../src/tool-db.js";

const USAGE = `Використання: npm run reset-password -w server -- --email <email адміністратора>
Новий пароль береться з WIKIRAZOM_ADMIN_PASSWORD; без неї генерується і показується один раз.`;

/** 24 characters with letters and digits, so it passes the workspace's "letters and digits" rule. */
function randomPassword(): string {
    for (;;) {
        const value = randomBytes(18).toString("base64url");
        if (/\d/.test(value) && /[a-z]/i.test(value)) return value;
    }
}

async function main(): Promise<void> {
    const { values } = parseArgs({ options: { email: { type: "string" }, help: { type: "boolean", short: "h" } } });
    if (values.help || !values.email) {
        console.log(USAGE);
        if (!values.help) process.exitCode = 1;
        return;
    }
    const envFile = new URL("../.env", import.meta.url);
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    const given = process.env.WIKIRAZOM_ADMIN_PASSWORD || undefined;
    const password = given ?? randomPassword();
    const email = await withToolDb(async (db) => {
        const admin = await adminActor(db, values.email!);
        await createServices(db).updateUser(admin, admin.id, { password });
        return admin.email;
    });
    console.log(given ? `Пароль ${email} змінено, усі його сесії завершено.` : `Новий пароль ${email}: ${password}\nЗмініть його після входу. Усі попередні сесії завершено.`);
}

main().catch((error: unknown) => {
    console.error(`Не вдалося змінити пароль: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
});
