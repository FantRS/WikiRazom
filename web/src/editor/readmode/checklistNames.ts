/** A checklist row's box. BlockNote renders it without a label, so the row's own text is its accessible name. */
const BOX = '[data-content-type="checkListItem"] input[type="checkbox"]';
const FALLBACK_NAME = "Пункт списку";

/** Names each checklist box after its row's text, so a screen reader says what the box is for. Idempotent. */
export function nameChecklistBoxes(root: ParentNode): void {
    for (const box of root.querySelectorAll<HTMLInputElement>(BOX)) {
        const row = box.closest('[data-content-type="checkListItem"]');
        const text = (row?.querySelector(".bn-inline-content") ?? row)?.textContent?.replace(/\s+/g, " ").trim() ?? "";
        const name = text || FALLBACK_NAME;
        if (box.getAttribute("aria-label") !== name) box.setAttribute("aria-label", name);
    }
}

/** Removes the names when read mode ends, so the editable boxes keep none of them. */
export function clearChecklistNames(root: ParentNode): void {
    for (const box of root.querySelectorAll<HTMLInputElement>(BOX)) box.removeAttribute("aria-label");
}
