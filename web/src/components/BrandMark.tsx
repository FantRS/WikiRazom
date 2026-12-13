/**
 * The product mark: an accent tile with a white W and a bright spark dot. Geometry matches web/public/favicon.svg;
 * the colours come from the --app-brand-* tokens in styles/brand.css. Shared by the sidebar, the mobile header and the login.
 */
export function BrandMark({ size = 28 }: { size?: number }) {
    return (
        <span className="brand-mark" aria-hidden style={{ width: size, height: size, borderRadius: Math.round(size * 0.23) }}>
            {/* viewBox zooms the 512 mark so the W fills about 62% of the tile, leaving room for the rounded corners. */}
            <svg className="brand-mark-glyph" viewBox="9 9 494 494" focusable="false">
                <path className="brand-mark-letter" d="M66 150Q111 131 157 160L194 293L235 190H277L318 293L355 160Q401 131 446 150L373 363Q342 358 307 387L256 281L205 387Q170 358 139 363Z" />
                <circle className="brand-mark-spark" cx="256" cy="123" r="33" />
            </svg>
        </span>
    );
}

/**
 * Text logo with an accent dot between the parts of the name: "WikiRazom" shows the dot in the accent colour.
 * A name without a dot is rendered as plain text.
 */
export function BrandWordmark({ name = "WikiRazom" }: { name?: string }) {
    const [head, ...tail] = name.split("·");
    if (tail.length === 0) return <span className="brand-wordmark">{name}</span>;
    return (
        <span className="brand-wordmark">
            {head}
            <span className="brand-wordmark-dot">·</span>
            {tail.join("·")}
        </span>
    );
}
