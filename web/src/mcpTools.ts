// Copied from server/src/contract.ts (MCP_TOOLS). Keep in sync with the server contract.
import type { Level } from "../../server/src/types";

export interface McpToolInfo {
    name: string;
    level: Level;
    description: string;
}

export const MCP_TOOLS: McpToolInfo[] = [
    { name: "whoami", level: "read", description: "Хто я і який у мене доступ" },
    { name: "list_spaces", level: "read", description: "Список доступних просторів" },
    { name: "get_page_tree", level: "read", description: "Дерево сторінок простору" },
    { name: "search", level: "read", description: "Повнотекстовий пошук" },
    { name: "read_page", level: "read", description: "Прочитати сторінку (Markdown)" },
    { name: "get_page_history", level: "read", description: "Історія версій сторінки" },
    { name: "list_stale_pages", level: "read", description: "Сторінки з простроченим переглядом" },
    { name: "list_comments", level: "read", description: "Коментарі сторінки" },
    { name: "list_proposals", level: "read", description: "Пропозиції змін" },
    { name: "list_attachments", level: "read", description: "Вкладення сторінки (назви, типи, розміри, адреси)" },
    { name: "add_comment", level: "comment", description: "Додати коментар" },
    { name: "propose_edit", level: "propose", description: "Запропонувати нову версію сторінки" },
    { name: "propose_new_page", level: "propose", description: "Запропонувати нову сторінку" },
    { name: "update_page", level: "edit", description: "Змінити сторінку напряму" },
    { name: "create_page", level: "edit", description: "Створити сторінку напряму" },
    { name: "content_guide", level: "read", description: "Посібник з авторства Markdown і блоків" },
    { name: "get_outline", level: "read", description: "Заголовки сторінки з id розділів і рядками" },
    { name: "read_section", level: "read", description: "Прочитати один розділ" },
    { name: "validate_content", level: "read", description: "Перевірити Markdown без збереження" },
    { name: "replace_section", level: "propose", description: "Замінити вміст розділу" },
    { name: "insert_section", level: "propose", description: "Додати розділ перед або після іншого" },
    { name: "delete_section", level: "propose", description: "Видалити розділ з підрозділами" },
    { name: "append_to_page", level: "propose", description: "Додати текст у кінець сторінки" },
    { name: "find_replace", level: "propose", description: "Замінити фрагмент тексту" },
    { name: "insert_chart", level: "propose", description: "Вставити графік" },
    { name: "insert_kpi", level: "propose", description: "Вставити ключові показники" },
    { name: "insert_diagram", level: "propose", description: "Вставити діаграму Mermaid" },
    { name: "insert_formula", level: "propose", description: "Вставити формулу" },
    { name: "insert_callout", level: "propose", description: "Вставити виноску" },
    { name: "insert_table", level: "propose", description: "Вставити таблицю" },
    { name: "insert_checklist", level: "propose", description: "Вставити чек-лист" },
];
