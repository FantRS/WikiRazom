/*
 * Starter diagrams for the mermaid editor's template gallery. Pure data: Ukrainian labels, valid Mermaid 12 syntax.
 */

export interface MermaidTemplate {
    id: string;
    /** Name shown on the gallery button. */
    title: string;
    /** Kind of diagram in Mermaid terms, shown under the title. */
    kind: string;
    source: string;
}

export const MERMAID_TEMPLATES: MermaidTemplate[] = [
    {
        id: "flowchart",
        title: "Блок-схема",
        kind: "flowchart",
        source: `flowchart TD
    A([Заявка надійшла]) --> B{Є всі дані?}
    B -- Так --> C[Передати на погодження]
    B -- Ні --> D[Запросити дані у клієнта]
    D --> B
    C --> E{Схвалено?}
    E -- Так --> F([Виконати])
    E -- Ні --> G[Повернути на доопрацювання]`,
    },
    {
        id: "sequence",
        title: "Послідовність",
        kind: "sequenceDiagram",
        source: `sequenceDiagram
    participant Client as Клієнт
    participant Site as Сайт
    participant Billing as Облік
    Client->>Site: Оформити замовлення
    Site->>Billing: Створити рахунок
    Billing-->>Site: Рахунок створено
    Site-->>Client: Підтвердження`,
    },
    {
        id: "gantt",
        title: "Діаграма Ганта",
        kind: "gantt",
        source: `gantt
    title План запуску
    dateFormat YYYY-MM-DD
    section Підготовка
    Збір вимог        :done, req, 2026-10-01, 5d
    Дизайн            :active, des, after req, 7d
    section Розробка
    Реалізація        :dev, after des, 14d
    Тестування        :test, after dev, 5d
    section Запуск
    Публікація        :milestone, rel, after test, 0d`,
    },
    {
        id: "mindmap",
        title: "Mind map",
        kind: "mindmap",
        source: `mindmap
  root((Проєкт))
    Цілі
      Зростання виручки
      Менше витрат
    Команда
      Ролі
      Навчання
    Ризики
      Терміни
      Бюджет`,
    },
    {
        id: "timeline",
        title: "Таймлайн",
        kind: "timeline",
        source: `timeline
    title Історія продукту
    2024 : Перший випуск
         : Пілот з трьома клієнтами
    2025 : Мобільний застосунок
         : Інтеграції з CRM
    2026 : Аналітика та звіти`,
    },
    {
        id: "er",
        title: "ER-діаграма",
        kind: "erDiagram",
        source: `erDiagram
    CLIENT ||--o{ ORDER : "робить"
    ORDER ||--|{ ORDER_ITEM : "містить"
    PRODUCT ||--o{ ORDER_ITEM : "входить до"
    CLIENT {
        int id PK
        string name
        string email
    }
    ORDER {
        int id PK
        date created
    }`,
    },
    {
        id: "state",
        title: "Стани",
        kind: "stateDiagram-v2",
        source: `stateDiagram-v2
    state "Чернетка" as Draft
    state "На перевірці" as Review
    state "Схвалено" as Approved
    [*] --> Draft
    Draft --> Review : надіслати
    Review --> Approved : схвалити
    Review --> Draft : повернути
    Approved --> [*]`,
    },
    {
        id: "pie",
        title: "Кругова",
        kind: "pie",
        source: `pie showData
    title Структура витрат
    "Зарплати" : 55
    "Оренда" : 15
    "Маркетинг" : 20
    "Інше" : 10`,
    },
];

export const DEFAULT_MERMAID_SOURCE = MERMAID_TEMPLATES[0].source;
