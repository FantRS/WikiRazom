/**
 * The unsent comment of a page (web/src/components/page/comments/commentDraft.ts). The page screen owns the draft, so
 * closing the comments drawer below 1200px does not discard it, and the composer keeps no copy of its own. The rules of
 * a send are checked directly; the wiring is checked against the sources, since the browser is not available here.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EMPTY_COMMENT_DRAFT, finishSending, startSending } from "../../web/src/components/page/comments/commentDraft.js";

function webSource(path: string): string {
    return readFileSync(fileURLToPath(new URL(`../../web/src/${path}`, import.meta.url)), "utf8");
}

describe("a send of the comment draft", () => {
    it("starts with the text kept and the send marked in flight", () => {
        expect(startSending({ text: "Довгий коментар", sending: false })).toEqual({ text: "Довгий коментар", sending: true });
    });

    it("clears the sent text once the send succeeds", () => {
        const sending = startSending({ text: "Привіт", sending: false });
        expect(finishSending(sending, "Привіт", true)).toEqual(EMPTY_COMMENT_DRAFT);
    });

    it("keeps the text when the send fails, so it can be sent again", () => {
        expect(finishSending({ text: "Привіт", sending: true }, "Привіт", false)).toEqual({ text: "Привіт", sending: false });
    });

    it("keeps text the reader typed while the send was in flight", () => {
        expect(finishSending({ text: "Привіт, ще одне", sending: true }, "Привіт", true)).toEqual({
            text: "Привіт, ще одне",
            sending: false,
        });
    });

    it("treats whitespace typed after the sent text as the same comment", () => {
        expect(finishSending({ text: "Привіт\n", sending: true }, "Привіт", true)).toEqual(EMPTY_COMMENT_DRAFT);
    });
});

describe("the comment draft lives in the page screen, not in the composer", () => {
    it("PagePage holds one draft and passes it to both the rail and the drawer", () => {
        const page = webSource("pages/PagePage.tsx");
        expect(page.match(/useState<CommentDraft>\(EMPTY_COMMENT_DRAFT\)/g)).toHaveLength(1);
        expect(page.match(/draft=\{commentDraft\}/g)).toHaveLength(2);
        expect(page.match(/onDraftChange=\{setCommentDraft\}/g)).toHaveLength(2);
    });

    it("the panel passes the draft down, and the composer keeps no state of its own", () => {
        expect(webSource("components/page/comments/CommentsPanel.tsx")).toMatch(/<CommentComposer\s+draft=\{draft\}\s+onDraftChange=\{onDraftChange\}/);
        expect(webSource("components/page/comments/CommentComposer.tsx")).not.toMatch(/useState/);
    });

    it("the editor body is memoized, so typing a comment does not re-render it", () => {
        expect(webSource("pages/PagePage.tsx")).toMatch(/const ReadingBody = memo\(function ReadingBody\(/);
    });
});
