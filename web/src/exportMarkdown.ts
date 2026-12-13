/** Saves several Markdown files as one .md document, separated by horizontal rules, and triggers a download. */
export function downloadMarkdownBundle(filename: string, files: { path: string; contentMd: string }[]): void {
    const body = files
        .map((file) => `<!-- ${file.path} -->\n\n${file.contentMd.trimEnd()}`)
        .join("\n\n---\n\n");
    const blob = new Blob([`${body}\n`], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
