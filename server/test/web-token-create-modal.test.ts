import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The one-time agent token is shown once and the server keeps only its hash, so the dialogs that can show it may be
// closed only by their own buttons. Checked against the sources, since the browser is not available here.

function webSource(path: string): string {
    return readFileSync(fileURLToPath(new URL(`../../web/src/${path}`, import.meta.url)), "utf8");
}

/** Opening tag of the first JSX element with this name. `=>` is matched first so arrow functions inside attributes do not end the tag. */
function openingTag(source: string, component: string): string {
    const tag = [...source.matchAll(new RegExp(`<${component}\\b(?:=>|[^>])*>`, "g"))].map((match) => match[0])[0];
    if (tag === undefined) throw new Error(`no <${component}> in source`);
    return tag;
}

describe("TokenCreateModal: the dialog that shows the token", () => {
    const source = webSource("components/admin/TokenCreateModal.tsx");
    const modal = openingTag(source, "Modal");

    it("is not closed by Esc or a backdrop click while the token is shown", () => {
        expect(modal).toContain("closeOnEscape={!created}");
        expect(modal).toContain("closeOnClickOutside={!created}");
    });

    it("hides the X while the token is shown", () => {
        expect(modal).toContain("withCloseButton={!created}");
    });

    it("still lets the admin leave through its Готово button", () => {
        expect(source).toMatch(/<Button onClick=\{onDone\}>Готово<\/Button>/);
    });
});

describe("AgentTokensModal: the tokens list under the create dialog", () => {
    const modal = openingTag(webSource("components/admin/AgentTokensModal.tsx"), "Modal");

    // Closing this modal unmounts the create dialog, and with it the token shown there, so it must stay open while that
    // dialog is open.
    it("is not closed by Esc, a backdrop click or the X while the create dialog is open", () => {
        expect(modal).toContain("closeOnEscape={!createOpened}");
        expect(modal).toContain("closeOnClickOutside={!createOpened}");
        expect(modal).toContain("withCloseButton={!createOpened}");
    });
});
