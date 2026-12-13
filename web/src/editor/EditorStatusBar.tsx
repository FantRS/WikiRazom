/*
 * Status line under the editor: word, character and reading-time counts, and when the local draft was last saved.
 */
import type { DocumentStats } from "./textStats";

/** Ukrainian plural: 1 слово, 2 слова, 5 слів. */
export function pluralUk(count: number, one: string, few: string, many: string): string {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
}

export interface EditorStatusBarProps {
    stats: DocumentStats;
    /** Time of the last local draft save in this session, or null before the first one. */
    savedAt: Date | null;
    /** The browser refused the last draft write. The status line then warns instead of showing the last save time. */
    draftFailed?: boolean;
}

export function EditorStatusBar({ stats, savedAt, draftFailed = false }: EditorStatusBarProps) {
    const time = savedAt?.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
    return (
        <div className="editor-statusbar">
            <span className="editor-statusbar-stats">
                {stats.words} {pluralUk(stats.words, "слово", "слова", "слів")}
                <span className="meta-dot" aria-hidden="true" />
                {stats.characters} {pluralUk(stats.characters, "символ", "символи", "символів")}
                <span className="meta-dot" aria-hidden="true" />
                {stats.readingMinutes > 0 ? `~${stats.readingMinutes} хв читання` : "Порожньо"}
            </span>
            {draftFailed ? (
                <span className="editor-statusbar-draft is-failed" role="status">
                    Чернетку не вдалося зберегти на цьому пристрої
                </span>
            ) : (
                time && <span className="editor-statusbar-draft">Чернетку збережено локально {time}</span>
            )}
        </div>
    );
}
