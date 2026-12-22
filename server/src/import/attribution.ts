/**
 * The people and times of imported content, as the source had them. The wiki writes as the importing admin at the time
 * of the import; these put the original author and time on what the import wrote. The audit log still names who imported.
 */
import type { Db } from "../db.js";

/** Who made something at the source and when; a part left out keeps what the wiki recorded. */
export interface Origin {
    by?: string;
    at?: string;
}

/**
 * A page's creation and its first revision get `created`. Its last change and revision `version` get `updated` while
 * that revision is still the page's latest, so a page edited in the wiki since keeps its editor. Rows already right are
 * not written.
 */
export async function attributePage(db: Db, pageId: string, created: Origin, updated: Origin, version: number | undefined): Promise<void> {
    await db.tx(async (t) => {
        await stamp(t, "pages", "created_by", "created_at", "id = $1", [pageId], created);
        await stamp(t, "revisions", "actor", "created_at", "page_id = $1 AND version = 1", [pageId], created);
        if (version === undefined) return;
        await stamp(t, "pages", "updated_by", "updated_at", "id = $1 AND version = $2", [pageId, version], updated);
        await stamp(t, "revisions", "actor", "created_at", "page_id = $1 AND version = $2", [pageId, version], updated);
    });
}

/** A comment's author and time, and whether it was resolved at the source. */
export async function attributeComment(db: Db, commentId: string, origin: Origin, resolved: boolean): Promise<void> {
    await db.tx(async (t) => {
        await stamp(t, "comments", "author", "created_at", "id = $1", [commentId], origin);
        if (resolved) await t.query("UPDATE comments SET resolved = TRUE WHERE id = $1", [commentId]);
    });
}

/** Sets `<who>_type`/`<who>_id` to the user `origin.by` and `when` to `origin.at` on the rows `where` picks. */
async function stamp(db: Pick<Db, "query">, table: string, who: string, when: string, where: string, params: unknown[], origin: Origin): Promise<void> {
    if (!origin.by && !origin.at) return;
    const by = `$${params.length + 1}::text`;
    const at = `$${params.length + 2}::timestamptz`;
    await db.query(
        `UPDATE ${table} SET ${who}_type = CASE WHEN ${by} IS NULL THEN ${who}_type ELSE 'user' END, ${who}_id = COALESCE(${by}, ${who}_id),
                ${when} = COALESCE(${at}, ${when})
          WHERE ${where} AND (${who}_id IS DISTINCT FROM COALESCE(${by}, ${who}_id) OR ${when} IS DISTINCT FROM COALESCE(${at}, ${when}))`,
        [...params, origin.by ?? null, origin.at ?? null],
    );
}
