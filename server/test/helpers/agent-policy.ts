import type { Db } from "../../src/db.js";
import { settingsFor } from "../../src/settings/store.js";

/**
 * Lets an edit-level agent token write directly in this database by turning content.agentsMustPropose off. The default
 * (an agent's changes are proposals) is enforced and tested in test/auth-policy.test.ts. Suites that test other behaviour
 * of the direct-write path call this in their setup, so the proposal rule does not hide what they check.
 */
export async function allowDirectAgentWrites(db: Db): Promise<void> {
    const fixture = { type: "user" as const, id: "test-fixture", name: "Тест", email: "", isAdmin: true };
    await settingsFor(db).update(fixture, { "content.agentsMustPropose": false });
}
