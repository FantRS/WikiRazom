import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downloadMarkdownBundle } from "../../web/src/exportMarkdown.js";

interface FakeLink {
    href: string;
    download: string;
    click: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
}

let link: FakeLink;
let blobs: Blob[];

beforeEach(() => {
    link = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    blobs = [];
    (globalThis as { document?: unknown }).document = {
        createElement: () => link,
        body: { appendChild: vi.fn() },
    };
    (globalThis as { window?: unknown }).window = { setTimeout: vi.fn() };
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
        blobs.push(blob as Blob);
        return "blob:test";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});

afterEach(() => {
    delete (globalThis as { document?: unknown }).document;
    delete (globalThis as { window?: unknown }).window;
    vi.restoreAllMocks();
});

async function bundleText(files: { path: string; contentMd: string }[]): Promise<string> {
    downloadMarkdownBundle("space.md", files);
    expect(blobs).toHaveLength(1);
    return blobs[0].text();
}

describe("downloadMarkdownBundle", () => {
    it("writes each page under a path comment, separated by horizontal rules", async () => {
        const text = await bundleText([
            { path: "a.md", contentMd: "# A\n\n" },
            { path: "b/c.md", contentMd: "text  \n" },
        ]);
        expect(text).toBe("<!-- a.md -->\n\n# A\n\n---\n\n<!-- b/c.md -->\n\ntext\n");
    });

    it("keeps pages with duplicate paths as separate sections instead of dropping one", async () => {
        const text = await bundleText([
            { path: "dup.md", contentMd: "first" },
            { path: "dup.md", contentMd: "second" },
        ]);
        expect(text.match(/<!-- dup\.md -->/g)).toHaveLength(2);
        expect(text).toContain("first");
        expect(text).toContain("second");
    });

    it("keeps very long titles and content intact", async () => {
        const path = `${"Довга назва ".repeat(40)}.md`;
        const content = "x".repeat(200_000);
        const text = await bundleText([{ path, contentMd: content }]);
        expect(text).toContain(`<!-- ${path} -->`);
        expect(text).toContain(content);
    });

    it("writes a single newline for an empty space", async () => {
        expect(await bundleText([])).toBe("\n");
    });

    it("downloads through a temporary link with the given file name and cleans up", () => {
        downloadMarkdownBundle("ENG.md", [{ path: "a.md", contentMd: "a" }]);
        expect(link.download).toBe("ENG.md");
        expect(link.href).toBe("blob:test");
        expect(link.click).toHaveBeenCalledTimes(1);
        expect(link.remove).toHaveBeenCalledTimes(1);
    });
});
