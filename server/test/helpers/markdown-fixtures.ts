/** A Ukrainian Markdown table of about 16 KB, the shape that dominated the event loop in the baseline. */
export function bigTable(seed: number): string {
    const header = "| Ряд | Значення | Опис |\n|---|---|---|\n";
    const rows: string[] = [];
    let size = header.length;
    for (let r = 0; size < 16 * 1024; r++) {
        const row = `| рядок ${seed}-${r} | значення ${r * 7} | опис комірки номер ${r}, з **жирним** текстом |`;
        rows.push(row);
        size += row.length + 1;
    }
    return header + rows.join("\n") + "\n";
}
