/**
 * The database for a command-line tool (setup, import, password reset). With PGlite files the tool takes the data
 * directory for its run, as the server does, so the two never open the same files together; PostgreSQL needs no claim.
 */
import { type Db, openDb } from "./db.js";
import { normalizeEmail } from "./identity.js";
import { settingsFor } from "./settings/store.js";
import { claimPidFile, dataDirFromEnv, removePidFile, usesPgliteFiles } from "./stop-channel.js";
import type { Actor } from "./types.js";

export async function withToolDb<T>(work: (db: Db) => Promise<T>): Promise<T> {
    const dataDir = dataDirFromEnv();
    const claimed = usesPgliteFiles();
    if (claimed) claimPidFile(dataDir, { pid: process.pid, port: 0, startedAt: new Date().toISOString() });
    let db: Db | undefined;
    try {
        db = await openDb();
        // The workspace's settings, such as the password rules, are read before the tool acts on them.
        await settingsFor(db).ready;
        return await work(db);
    } finally {
        try {
            await db?.close();
        } finally {
            if (claimed) removePidFile(dataDir);
        }
    }
}


/** The active workspace administrator with this email, as the actor a tool writes as. */
export async function adminActor(db: Db, email: string): Promise<Extract<Actor, { type: "user" }>> {
    const row = await db.one<{ id: string; name: string; email: string; is_admin: boolean; disabled: boolean }>(
        "SELECT id, name, email, is_admin, disabled FROM users WHERE email = $1",
        [normalizeEmail(email)],
    );
    if (!row || row.disabled) throw new Error(`Активного користувача ${email} немає`);
    if (!row.is_admin) throw new Error(`${email} не адміністратор робочого простору`);
    return { type: "user", id: row.id, name: row.name, email: row.email, isAdmin: true };
}
