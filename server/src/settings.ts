/** Key/value server state in the `settings` table (JSON values). */
import type { Db } from "./db.js";

export async function getSetting<T>(db: Db, key: string): Promise<T | null> {
    const row = await db.one<{ value: T }>("SELECT value FROM settings WHERE key = $1", [key]);
    return row ? row.value : null;
}

export async function setSetting(db: Db, key: string, value: unknown): Promise<void> {
    await db.query(
        `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [key, JSON.stringify(value)],
    );
}
