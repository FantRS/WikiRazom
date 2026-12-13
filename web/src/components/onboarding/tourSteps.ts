// Steps of the spotlight tour over the real interface. The targets are data-tour attributes in the components. A step whose
// target is missing or off screen (no favourites yet, no edit right, a space page not open) is skipped without a word.

import type { TourSide } from "./tourPlacement";

export interface TourStep {
    id: string;
    title: string;
    text: string;
    /** data-tour selectors. The frame covers every visible match, so two adjacent items share one frame. */
    targets: string[];
    /** Where the tip is preferred, first choice first. */
    sides: TourSide[];
}

/** The sidebar steps, for a window wider than the phone layout. */
export const DESKTOP_TOUR: TourStep[] = [
    {
        id: "spaces",
        title: "Простори й сторінки",
        text: "Простори зібрані в списку. Відкрийте простір, щоб побачити його дерево сторінок.",
        targets: ['[data-tour="spaces"]'],
        sides: ["right", "bottom", "top"],
    },
    {
        id: "search",
        title: "Пошук",
        text: "Натисніть Ctrl K або /, щоб знайти сторінку за назвою чи текстом.",
        targets: ['[data-tour="search"]', '[data-tour="search-header"]'],
        sides: ["right", "bottom", "top"],
    },
    {
        id: "review",
        title: "Пропозиції й актуалізація",
        text: "Цифри показують, скільки пропозицій чекає на розгляд і скільки сторінок треба перевірити.",
        targets: ['[data-tour="proposals"]', '[data-tour="stale"]'],
        sides: ["right", "bottom", "top"],
    },
    {
        id: "favorites",
        title: "Обране",
        text: "Сторінка, позначена зіркою, потрапляє сюди. До неї можна повернутися в один клік.",
        targets: ['[data-tour="favorites"]'],
        sides: ["right", "bottom", "top"],
    },
    {
        id: "user-menu",
        title: "Меню користувача",
        text: "Тут тема, вихід і пункт «Інструкція». Він відкриває сторінку з довідкою.",
        targets: ['[data-tour="user-menu"]'],
        sides: ["right", "top", "bottom"],
    },
    {
        id: "new-page",
        title: "Нова сторінка",
        text: "Створює сторінку в цьому просторі. Кнопки немає, якщо у вас немає права редактора.",
        targets: ['[data-tour="new-page"]'],
        sides: ["bottom", "left", "top"],
    },
];

/** The bottom bar of a phone, in place of the sidebar: the sidebar steps become one step for the spaces. */
export const MOBILE_TOUR: TourStep[] = [
    {
        id: "spaces",
        title: "Простори",
        text: "Тут список просторів і дерево їхніх сторінок. Натисніть, щоб відкрити панель.",
        targets: ['[data-tour="nav-spaces"]'],
        sides: ["top"],
    },
    {
        id: "search",
        title: "Пошук",
        text: "Знайдіть сторінку за назвою або за текстом.",
        targets: ['[data-tour="nav-search"]'],
        sides: ["top"],
    },
    {
        id: "favorites",
        title: "Обране",
        text: "Сторінки, позначені зіркою, зібрані тут.",
        targets: ['[data-tour="nav-favorites"]'],
        sides: ["top"],
    },
    {
        id: "new-page",
        title: "Нова сторінка",
        text: "Створює сторінку в цьому просторі, якщо у вас є право редактора.",
        targets: ['[data-tour="new-page"]'],
        sides: ["bottom", "top"],
    },
];

/** The steps whose targets are present. `present` answers for one selector: in the DOM and on screen. */
export function stepsWithTargets(steps: TourStep[], present: (selector: string) => boolean): TourStep[] {
    return steps.filter((step) => step.targets.some(present));
}
