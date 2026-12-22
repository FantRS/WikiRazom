/**
 * A new password for a workspace administrator who cannot sign in, set from the server's console:
 *   npm run reset-password -w server -- --email admin@example.com
 *   docker compose run --rm --no-deps -T server node --import tsx server/scripts/reset-password.ts --email admin@example.com
 * A random password is printed once; with --password-from-env the password is WIKIRAZOM_ADMIN_PASSWORD instead, so a
 * setup password left in .env is never reused by accident. The password rules of the workspace apply, and every
 * session of the account ends, as when an administrator changes it in the wiki.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { createServices } from "../src/services.js";
import { settingsFor } from "../src/settings/store.js";
import { adminActor, withToolDb } from "../src/tool-db.js";

const USAGE = `Використання: npm run reset-password -w server -- --email <email адміністратора> [--password-from-env]
Без --password-from-env новий пароль генерується і показується один раз; з ним береться з WIKIRAZOM_ADMIN_PASSWORD.`;

/** At least 24 characters and the workspace's minimum, with letters and digits for the "letters and digits" rule. */
function randomPassword(minLength: number): string {
    const length = Math.max(24, minLength);
    for (;;) {
        const value = randomBytes(length).toString("base64url").slice(0, length);
        if (/\d/.test(value) && /[a-z]/i.test(value)) return value;
    }
}

async function main(): Promise<void> {
    const { values } = parseArgs({
        options: { email: { type: "string" }, "password-from-env": { type: "boolean" }, help: { type: "boolean", short: "h" } },
    });
    if (values.help || !values.email) {
        console.log(USAGE);
        if (!values.help) process.exitCode = 1;
        return;
    }
    const envFile = new URL("../.env", import.meta.url);
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    const given = values["password-from-env"];
    if (given && !process.env.WIKIRAZOM_ADMIN_PASSWORD) throw new Error("--password-from-env потребує WIKIRAZOM_ADMIN_PASSWORD");
    const { email, password } = await withToolDb(async (db) => {
        const admin = await adminActor(db, values.email!);
        const password = given ? process.env.WIKIRAZOM_ADMIN_PASSWORD! : randomPassword(settingsFor(db).get("security.passwordMinLength"));
        await createServices(db).updateUser(admin, admin.id, { password });
        return { email: admin.email, password };
    });
    console.log(given ? `Пароль ${email} змінено на WIKIRAZOM_ADMIN_PASSWORD, усі його сесії завершено.` : `Новий пароль ${email}: ${password}\nЗмініть його після входу. Усі попередні сесії завершено.`);
}

main().catch((error: unknown) => {
    console.error(`Не вдалося змінити пароль: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
});
