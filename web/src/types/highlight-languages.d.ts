// highlight.js ships per-language grammars without type declarations; each is a LanguageFn.
declare module "highlight.js/lib/languages/*" {
    const language: import("highlight.js").LanguageFn;
    export default language;
}
