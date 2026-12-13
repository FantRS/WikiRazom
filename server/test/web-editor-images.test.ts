// @vitest-environment jsdom
import { defaultBlockSpecs } from "@blocknote/core";
import { describe, expect, it } from "vitest";
import { markImagesLazy, withLazyImages } from "../../web/src/editor/lazyImages.js";
import { editorSchema } from "../../web/src/editor/schema.js";

// Editor pictures must not all start loading when the page opens: BlockNote sets src on every image block, so the
// schema marks each rendered picture loading="lazy" and decoding="async", in edit and read mode alike.

type ImageRender = typeof defaultBlockSpecs.image.implementation.render;
type ImageBlock = Parameters<ImageRender>[0];

/**
 * An image block as BlockNote stores it (defaults left out, as the editor does). BlockNote types previewWidth as a number,
 * but an unsized picture leaves it out, so the block is cast once, here.
 */
function imageBlock(url: string): ImageBlock {
    const props: Omit<ImageBlock["props"], "previewWidth"> = {
        url,
        name: "diagram",
        caption: "",
        textAlignment: "left",
        backgroundColor: "default",
        showPreview: true,
    };
    return { id: "image-1", type: "image", props, content: undefined, children: [] } as unknown as ImageBlock;
}

/** The `this` of a block render in the DOM: no node view, so no props, and empty DOM attributes. */
function renderContext(spec: typeof defaultBlockSpecs.image): ThisParameterType<ImageRender> {
    return { blockContentDOMAttributes: {}, renderType: "dom", props: undefined, propSchema: spec.config.propSchema };
}

/** The editor argument of a render. These tests render without an editor, so only the field the render reads is set. */
function editorStub(isEditable: boolean): Parameters<ImageRender>[1] {
    return { isEditable } as unknown as Parameters<ImageRender>[1];
}

describe("markImagesLazy", () => {
    it("marks every picture of a rendered block and leaves the other elements alone", () => {
        const root = document.createElement("div");
        root.innerHTML = '<figure><img src="a.png"><img src="b.png" loading="eager"></figure><p><span>text</span></p>';

        markImagesLazy(root);

        for (const image of root.querySelectorAll("img")) {
            expect(image.getAttribute("loading")).toBe("lazy");
            expect(image.getAttribute("decoding")).toBe("async");
        }
        expect(root.querySelector("p")?.getAttributeNames()).toEqual([]);
        expect(root.querySelector("span")?.getAttributeNames()).toEqual([]);
    });
});

describe("withLazyImages", () => {
    it("runs the stock render with its own this and arguments, then marks the pictures it returns", () => {
        const seen: { self: unknown; args: unknown[] }[] = [];
        const stock = {
            config: { type: "fake" },
            implementation: {
                meta: { code: false },
                render(this: unknown, ...args: unknown[]) {
                    seen.push({ self: this, args });
                    const dom = document.createElement("div");
                    dom.innerHTML = '<img src="a.png">';
                    return { dom };
                },
            },
        };
        const wrapped = withLazyImages(stock);
        const self = { renderType: "dom" };
        const block = { id: "b1" };
        const editor = { isEditable: false };

        const rendered = wrapped.implementation.render.call(self, block, editor) as { dom: HTMLElement };

        expect(seen).toHaveLength(1);
        expect(seen[0].self).toBe(self);
        expect(seen[0].args).toEqual([block, editor]);
        expect(rendered.dom.querySelector("img")?.getAttribute("loading")).toBe("lazy");
        expect(rendered.dom.querySelector("img")?.getAttribute("decoding")).toBe("async");
    });

    it("keeps the rest of the spec and does not change the spec it wraps", () => {
        const stock = {
            config: { type: "fake" },
            implementation: {
                meta: { code: false },
                render(..._args: unknown[]) {
                    const dom = document.createElement("div");
                    dom.innerHTML = '<img src="a.png">';
                    return { dom };
                },
            },
        };
        const wrapped = withLazyImages(stock);

        expect(wrapped.config).toBe(stock.config);
        expect(wrapped.implementation.meta).toBe(stock.implementation.meta);
        expect(wrapped.implementation.render).not.toBe(stock.implementation.render);
        const plain = stock.implementation.render.call({}, {}, {}) as { dom: HTMLElement };
        expect(plain.dom.querySelector("img")?.getAttribute("loading")).toBeNull();
    });
});

describe("editor image block", () => {
    it("renders its picture with loading=lazy and decoding=async in edit and read mode", () => {
        const spec = editorSchema.blockSpecs.image;
        for (const isEditable of [true, false]) {
            const block = imageBlock("/attachments/diagram.png");
            const rendered = spec.implementation.render.call(renderContext(spec), block, editorStub(isEditable)) as {
                dom: HTMLElement;
            };
            const image = rendered.dom.querySelector("img.bn-visual-media");

            expect(image?.getAttribute("src")).toBe("/attachments/diagram.png");
            expect(image?.getAttribute("loading")).toBe("lazy");
            expect(image?.getAttribute("decoding")).toBe("async");
        }
    });

    it("leaves BlockNote's own image spec as it was", () => {
        const spec = defaultBlockSpecs.image;
        const block = imageBlock("/attachments/diagram.png");
        const rendered = spec.implementation.render.call(renderContext(spec), block, editorStub(false)) as {
            dom: HTMLElement;
        };

        expect(rendered.dom.querySelector("img")?.getAttribute("loading")).toBeNull();
    });
});
