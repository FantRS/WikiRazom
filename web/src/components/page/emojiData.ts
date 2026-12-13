/**
 * The emoji a page icon can be picked from: a fixed list, grouped into categories. Each entry is [emoji, name, keywords].
 * The name is shown on hover and read by screen readers; keywords (English and Ukrainian) make the search find it. Every
 * emoji here is one pictographic grapheme of at most 16 UTF-8 bytes, so the server accepts it (a test checks that).
 */
export type EmojiEntry = readonly [emoji: string, name: string, keywords: string];

export interface EmojiCategory {
    key: string;
    label: string;
    /** The glyph shown on the category tab. */
    tab: string;
    entries: readonly EmojiEntry[];
}

const PEOPLE: readonly EmojiEntry[] = [
    ["😀", "Усмішка", "smile happy люди радість"],
    ["😊", "Тепла усмішка", "smile warm тепло"],
    ["🙂", "Легка усмішка", "slight smile легко"],
    ["🤔", "Роздум", "think thinking думка питання"],
    ["😎", "Упевненість", "cool confident крутий"],
    ["🤓", "Ботан", "nerd geek ботанік"],
    ["🥳", "Святкування", "party celebrate свято"],
    ["🧐", "Уважність", "monocle detail уважно"],
    ["😴", "Сон", "sleep tired сон"],
    ["🤝", "Домовленість", "handshake deal угода співпраця"],
    ["👍", "Схвалення", "thumbs up like добре"],
    ["👏", "Оплески", "clap applause оплески"],
    ["🙌", "Ура", "celebrate hands ура"],
    ["🙏", "Прохання", "please thanks дякую прохання"],
    ["💪", "Сила", "strong power сила"],
    ["👀", "Погляд", "eyes look огляд"],
    ["🧠", "Мозок", "brain idea мозок ідея"],
    ["👩‍💻", "Розробниця", "developer engineer розробник"],
    ["👨‍🏫", "Викладач", "teacher навчання"],
    ["🧑‍💼", "Керівник", "manager business бізнес"],
    ["👩‍🔬", "Дослідниця", "scientist research дослідження"],
    ["🧑‍🎨", "Дизайнер", "designer art дизайн"],
    ["🧑‍🚀", "Пілот", "astronaut pilot космос"],
    ["👋", "Привітання", "wave hello привіт"],
    ["✋", "Стоп", "hand stop зупинитися"],
    ["🫶", "Підтримка", "heart hands support підтримка"],
    ["👥", "Команда", "team people команда люди"],
    ["🗣️", "Розмова", "speaking talk розмова"],
    ["🦸", "Герой", "hero супергерой"],
    ["🥷", "Ніндзя", "ninja секретно"],
];

const NATURE: readonly EmojiEntry[] = [
    ["🌱", "Паросток", "sprout seedling ріст"],
    ["🌿", "Листок", "herb leaf листя"],
    ["🌲", "Ялина", "evergreen tree ліс"],
    ["🌳", "Дерево", "tree дерево"],
    ["🌵", "Кактус", "cactus кактус"],
    ["🍀", "Конюшина", "clover лаки"],
    ["🌸", "Квітка", "blossom квітка"],
    ["🌻", "Соняшник", "sunflower соняшник"],
    ["🌹", "Троянда", "rose троянда"],
    ["🍁", "Осіннє листя", "maple leaf осінь"],
    ["🍄", "Гриб", "mushroom гриб"],
    ["🌊", "Хвиля", "wave ocean океан море"],
    ["🔥", "Вогонь", "fire hot вогонь"],
    ["⛰️", "Гора", "mountain гора"],
    ["🌋", "Вулкан", "volcano вулкан"],
    ["❄️", "Сніжинка", "snow snowflake сніг"],
    ["☀️", "Сонце", "sun sunny сонце"],
    ["🌙", "Місяць", "moon місяць"],
    ["⭐", "Зірка", "star зірка"],
    ["🌈", "Веселка", "rainbow веселка"],
    ["☁️", "Хмара", "cloud хмара"],
    ["🌍", "Земля", "earth world світ земля"],
    ["🐶", "Собака", "dog пес"],
    ["🐱", "Кіт", "cat кіт"],
    ["🦉", "Сова", "owl сова"],
    ["🐝", "Бджола", "bee бджола"],
    ["🦋", "Метелик", "butterfly метелик"],
    ["🐢", "Черепаха", "turtle черепаха"],
    ["🐬", "Дельфін", "dolphin дельфін"],
    ["🐘", "Слон", "elephant слон"],
];

const FOOD: readonly EmojiEntry[] = [
    ["🍎", "Яблуко", "apple яблуко"],
    ["🍐", "Груша", "pear груша"],
    ["🍊", "Апельсин", "orange апельсин мандарин"],
    ["🍋", "Лимон", "lemon лимон"],
    ["🍇", "Виноград", "grapes виноград"],
    ["🍓", "Полуниця", "strawberry полуниця ягоди"],
    ["🥝", "Ківі", "kiwi ківі"],
    ["🍑", "Персик", "peach персик"],
    ["🥑", "Авокадо", "avocado авокадо"],
    ["🥕", "Морква", "carrot морква"],
    ["🌽", "Кукурудза", "corn кукурудза"],
    ["🍞", "Хліб", "bread хліб"],
    ["🥐", "Круасан", "croissant круасан"],
    ["🧀", "Сир", "cheese сир"],
    ["🍕", "Піца", "pizza піца"],
    ["🍔", "Бургер", "burger бургер"],
    ["🌮", "Тако", "taco тако"],
    ["🍣", "Суші", "sushi суші"],
    ["🍜", "Локшина", "noodles локшина"],
    ["🍰", "Торт", "cake торт"],
    ["🍩", "Пончик", "donut пончик"],
    ["🍪", "Печиво", "cookie печиво"],
    ["☕", "Кава", "coffee кава"],
    ["🍵", "Чай", "tea чай"],
    ["🥤", "Напій", "drink напій"],
    ["🍺", "Пиво", "beer пиво"],
    ["🍷", "Вино", "wine вино"],
    ["🍫", "Шоколад", "chocolate шоколад"],
    ["🍽️", "Обід", "dinner plate обід їжа"],
];

const ACTIVITIES: readonly EmojiEntry[] = [
    ["⚽", "М'яч", "soccer ball футбол м'яч"],
    ["🏀", "Баскетбол", "basketball баскетбол"],
    ["🎯", "Ціль", "target goal ціль мета"],
    ["🏆", "Кубок", "trophy кубок перемога"],
    ["🥇", "Золото", "gold medal золото"],
    ["🎮", "Гра", "game gaming гра"],
    ["🎲", "Кубик", "dice кубик"],
    ["🧩", "Пазл", "puzzle пазл головоломка"],
    ["🎨", "Мистецтво", "art paint палітра мистецтво"],
    ["🎬", "Відео", "film clapper відео кіно"],
    ["🎤", "Мікрофон", "mic sing мікрофон співи"],
    ["🎧", "Навушники", "headphones music навушники музика"],
    ["🎸", "Гітара", "guitar гітара"],
    ["🎹", "Піаніно", "piano піаніно"],
    ["🏃", "Біг", "run running біг"],
    ["🚴", "Велоспорт", "bike cycling велоспорт"],
    ["🏊", "Плавання", "swim плавання"],
    ["🧘", "Йога", "yoga йога"],
    ["🎉", "Урочистість", "party popper урочистість"],
    ["🎂", "День народження", "birthday торт день народження"],
    ["🎁", "Подарунок", "gift подарунок"],
    ["🎈", "Кулька", "balloon кулька"],
    ["🎃", "Гарбуз", "pumpkin halloween гарбуз"],
    ["🎄", "Ялинка", "christmas tree ялинка різдво"],
    ["🪄", "Чарівна паличка", "magic wand чарівність"],
    ["🎭", "Театр", "theater drama театр"],
    ["🧗", "Скеля", "climb climbing скеля"],
    ["🎳", "Боулінг", "bowling боулінг"],
];

const TRAVEL: readonly EmojiEntry[] = [
    ["🚀", "Ракета", "rocket launch запуск ракета"],
    ["✈️", "Літак", "airplane plane flight літак політ"],
    ["🚗", "Автомобіль", "car авто"],
    ["🚕", "Таксі", "taxi таксі"],
    ["🚆", "Потяг", "train потяг"],
    ["🚢", "Корабель", "ship корабель"],
    ["🚲", "Велосипед", "bicycle велосипед"],
    ["🛴", "Самокат", "scooter самокат"],
    ["⛵", "Вітрильник", "sailboat яхта"],
    ["🗺️", "Мапа", "map карта мапа"],
    ["🧭", "Компас", "compass напрямок компас"],
    ["🏠", "Дім", "home house дім домівка"],
    ["🏢", "Офіс", "office building офіс"],
    ["🏥", "Лікарня", "hospital лікарня"],
    ["🏫", "Школа", "school школа"],
    ["🏦", "Банк", "bank банк"],
    ["🏰", "Фортеця", "castle фортеця"],
    ["🗼", "Вежа", "tower вежа"],
    ["🌃", "Місто вночі", "night city місто"],
    ["🏝️", "Острів", "island острів відпустка"],
    ["🏕️", "Табір", "camping camp табір"],
    ["🌐", "Глобус", "globe web інтернет"],
    ["🚪", "Двері", "door двері вхід"],
    ["🛣️", "Дорога", "road дорога шлях"],
    ["⛽", "Заправка", "fuel gas заправка"],
    ["🏁", "Фініш", "finish flag фініш"],
    ["🧳", "Багаж", "luggage багаж подорож"],
    ["🛒", "Кошик", "cart shopping кошик покупки"],
    ["🚧", "Ремонт", "construction ремонт робота"],
];

const OBJECTS: readonly EmojiEntry[] = [
    ["📘", "Синя книга", "book blue книга документація"],
    ["📗", "Зелена книга", "green book книга"],
    ["📙", "Помаранчева книга", "orange book книга"],
    ["📕", "Червона книга", "red book книга"],
    ["📚", "Книжки", "books library бібліотека книжки"],
    ["📖", "Відкрита книга", "open book читання"],
    ["📓", "Нотатник", "notebook нотатник"],
    ["📒", "Журнал", "ledger журнал"],
    ["📝", "Нотатка", "memo note нотатка запис"],
    ["✏️", "Олівець", "pencil олівець"],
    ["🖊️", "Ручка", "pen ручка"],
    ["📌", "Кнопка", "pin pushpin кнопка закріплено"],
    ["📎", "Скріпка", "paperclip скріпка вкладення"],
    ["📍", "Позначка", "location pin позначка"],
    ["🗂️", "Картки", "file tabs картки розділи"],
    ["📁", "Папка", "folder папка"],
    ["📂", "Відкрита папка", "open folder папка"],
    ["📊", "Діаграма", "bar chart діаграма звіт"],
    ["📈", "Зростання", "chart up зростання ріст"],
    ["📉", "Спад", "chart down спад"],
    ["🗓️", "Календар", "calendar календар"],
    ["📅", "Дата", "date дата"],
    ["⏰", "Будильник", "alarm будильник"],
    ["⌛", "Годинник", "hourglass time час"],
    ["💡", "Лампочка", "idea bulb ідея лампочка"],
    ["🔍", "Пошук", "search magnifier пошук"],
    ["🔑", "Ключ", "key ключ доступ"],
    ["🔒", "Замок", "lock замкнено закрито"],
    ["🔓", "Відкрито", "unlock відкрито"],
    ["🔗", "Посилання", "link посилання"],
    ["🛠️", "Інструменти", "tools інструменти налаштування"],
    ["🧪", "Пробірка", "test lab тест лабораторія"],
    ["💻", "Ноутбук", "laptop ноутбук"],
    ["📱", "Телефон", "phone смартфон телефон"],
    ["🖥️", "Монітор", "desktop monitor монітор"],
    ["💾", "Диск", "save disk диск збереження"],
    ["📦", "Коробка", "package box коробка пакунок"],
    ["🧾", "Чек", "receipt чек"],
    ["💰", "Гроші", "money гроші"],
    ["💼", "Портфель", "briefcase портфель робота"],
];

const SYMBOLS: readonly EmojiEntry[] = [
    ["✅", "Готово", "check done ready готово"],
    ["✔️", "Галочка", "check tick галочка"],
    ["❌", "Ні", "cross no ні"],
    ["⚠️", "Увага", "warning attention увага"],
    ["🚩", "Прапорець", "flag прапорець"],
    ["🔴", "Червоний", "red circle червоний"],
    ["🟢", "Зелений", "green circle зелений"],
    ["🟡", "Жовтий", "yellow circle жовтий"],
    ["🔵", "Синій", "blue circle синій"],
    ["🟣", "Фіолетовий", "purple circle фіолетовий"],
    ["⚫", "Чорний", "black circle чорний"],
    ["⚪", "Білий", "white circle білий"],
    ["❤️", "Серце", "heart love серце"],
    ["🧡", "Помаранчеве серце", "orange heart серце"],
    ["💚", "Зелене серце", "green heart серце"],
    ["💙", "Синє серце", "blue heart серце"],
    ["💜", "Фіолетове серце", "purple heart серце"],
    ["✨", "Блиск", "sparkles блиск"],
    ["💯", "Сто", "hundred сто"],
    ["♻️", "Переробка", "recycle переробка"],
    ["➕", "Плюс", "plus плюс додати"],
    ["➖", "Мінус", "minus мінус"],
    ["❓", "Питання", "question питання"],
    ["💬", "Коментар", "speech comment коментар"],
    ["🔔", "Сповіщення", "bell сповіщення"],
    ["🆕", "Новинка", "new новинка"],
    ["🆗", "Гаразд", "ok гаразд"],
    ["ℹ️", "Інформація", "info інформація"],
    ["🔁", "Повтор", "repeat повтор"],
    ["🔄", "Оновлення", "refresh update оновлення"],
];

/** Categories in the order of their tabs. The first one is the shortlist of the most used icons. */
export const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
    { key: "frequent", label: "Часті", tab: "⭐", entries: [] },
    { key: "people", label: "Люди", tab: "🙂", entries: PEOPLE },
    { key: "nature", label: "Природа", tab: "🌿", entries: NATURE },
    { key: "food", label: "Їжа", tab: "🍎", entries: FOOD },
    { key: "activities", label: "Активності", tab: "🎯", entries: ACTIVITIES },
    { key: "travel", label: "Подорожі", tab: "🚀", entries: TRAVEL },
    { key: "objects", label: "Об'єкти", tab: "📘", entries: OBJECTS },
    { key: "symbols", label: "Символи", tab: "✅", entries: SYMBOLS },
];

/** The most used icons for pages: looked up in the other categories, so each emoji is written once. */
const FREQUENT: readonly string[] = [
    "📘", "🚀", "💡", "✅", "📌", "🎯", "🧠", "🗂️", "🛠️", "📊", "🔒", "🌱", "🎉", "📝", "🧭", "🤝", "⚠️", "📎", "🏆", "🧪", "🌍", "🔥", "⭐", "❤️",
];

const ALL: readonly EmojiEntry[] = EMOJI_CATEGORIES.flatMap((category) => category.entries);

/** Entries of the "Часті" tab, in FREQUENT order. Emoji missing from the lists are skipped. */
export function frequentEntries(): EmojiEntry[] {
    return FREQUENT.flatMap((emoji) => {
        const entry = ALL.find(([char]) => char === emoji);
        return entry ? [entry] : [];
    });
}

/** Every entry of the picker, across the categories (the shortlist is not repeated here). */
export function allEmojiEntries(): readonly EmojiEntry[] {
    return ALL;
}

/** Entries whose name or keywords contain the query (case-insensitive). An empty query matches nothing. */
export function searchEmoji(query: string): EmojiEntry[] {
    const needle = query.trim().toLocaleLowerCase("uk");
    if (!needle) return [];
    return ALL.filter(([, name, keywords]) => name.toLocaleLowerCase("uk").includes(needle) || keywords.toLocaleLowerCase("uk").includes(needle));
}
