/*
 * Lazy loading of the editor's pictures. BlockNote draws an image block with its <img> already pointing at the file, so
 * the schema wraps the stock image spec: the pictures of each rendered block get loading="lazy" and decoding="async".
 * The browser then requests a picture when it nears the viewport instead of when the page opens. Edit and read mode
 * share the schema, so both get it. The attributes are set in the same task as BlockNote's render, before the block is
 * placed on the page.
 *
 * Plain TypeScript with DOM calls only and no BlockNote import, so the tests load this file alone.
 */

/** Marks every picture inside a rendered block as lazy. */
export function markImagesLazy(root: Element): void {
    root.querySelectorAll("img").forEach((image) => {
        image.setAttribute("loading", "lazy");
        image.setAttribute("decoding", "async");
    });
}

type StockRender = (this: unknown, ...args: unknown[]) => { dom: Element };

/**
 * The spec with its render wrapped: the stock render runs unchanged (same `this`, same arguments, same result), then its
 * pictures are marked lazy. The spec that is passed in is not changed.
 */
export function withLazyImages<Spec extends { implementation: { render: unknown } }>(spec: Spec): Spec {
    const stockRender = spec.implementation.render as StockRender;
    const implementation = {
        ...spec.implementation,
        render(this: unknown, ...args: unknown[]) {
            const rendered = stockRender.apply(this, args);
            markImagesLazy(rendered.dom);
            return rendered;
        },
    };
    return { ...spec, implementation } as Spec;
}
