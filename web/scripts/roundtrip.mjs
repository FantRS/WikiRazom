// Checks how markdown survives BlockNote parse -> serialize (what happens when a human opens and saves a page).
import { ServerBlockNoteEditor } from "@blocknote/server-util";

const samples = {
    headings: "# Заголовок\n\n## Підзаголовок\n\nЗвичайний абзац з **жирним**, *курсивом* і `кодом`.",
    lists: "- пункт один\n- пункт два\n    - вкладений\n\n1. перший\n2. другий",
    checklist: "- [ ] зробити\n- [x] зроблено",
    link: "Див. [інструкцію](https://example.com/doc) і https://example.com.",
    code: "```bash\nnpm run seed\n```",
    table: "| Поле | Значення |\n| --- | --- |\n| Власник | HR |\n| Термін | 30 днів |",
    quote: "> Важливо: не ділитися паролями.",
    image: "![схема](https://example.com/a.png)",
    hr: "Перед\n\n---\n\nПісля",
    html: "Текст <b>html</b> всередині",
};

const editor = ServerBlockNoteEditor.create();
let identical = 0;
for (const [name, md] of Object.entries(samples)) {
    const once = await editor.blocksToMarkdownLossy(await editor.tryParseMarkdownToBlocks(md));
    const twice = await editor.blocksToMarkdownLossy(await editor.tryParseMarkdownToBlocks(once));
    const same = once.trim() === md.trim();
    if (same) identical++;
    console.log(`== ${name}: ${same ? "IDENTICAL" : "CHANGED"}${once === twice ? ", stable after 1 pass" : ", NOT STABLE"}`);
    if (!same) console.log("  in : " + JSON.stringify(md) + "\n  out: " + JSON.stringify(once.trim()));
}
console.log(`${identical}/${Object.keys(samples).length} identical`);
