import { useText } from "../settings/SettingsProvider";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Loader, Modal, ScrollArea, Text, TextInput, VisuallyHidden, useMantineColorScheme } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import {
    IconArrowDown,
    IconArrowLeft,
    IconArrowUp,
    IconBook,
    IconClockExclamation,
    IconCornerDownLeft,
    IconFilePlus,
    IconFileText,
    IconGitPullRequest,
    IconHistory,
    IconHome,
    IconKeyboard,
    IconLayoutGrid,
    IconLogout,
    IconMoon,
    IconSearch,
    IconSettings,
    IconSparkles,
    IconStarFilled,
    IconSun,
    IconDeviceDesktop,
    IconZoomQuestion,
} from "@tabler/icons-react";
import { api, type SearchHit, type SpaceDto } from "../api";
import { discovery, useFavorites, type DiscoveryItem } from "../discovery";
import { useAsync } from "../hooks";
import { describeError, pluralUk } from "../format";
import { atLeast } from "../levels";
import { EmptyState, LoadingLines } from "./Common";
import { PageEmoji } from "./page/PageEmoji";
import { cutTitlePrefix, shiftRanges, stripTitlePrefix } from "../excerpt";
import { NoResultsIllustration } from "./illustrations";
import { startOnboarding } from "./onboarding/events";
import { AiPaletteAnswer, useAiPanel, useAiStatus } from "../ai";
import { useAiFeature } from "../settings/SettingsProvider";
import { useAuth, useMe } from "./AuthContext";
import { useSpaceContext } from "./SpaceContext";
import { CreatePageModal } from "./CreatePageModal";
import { SpaceFormModal } from "./SpaceFormModal";
import { defaultRowIndex, enterMayRun, paletteAnnouncement, resultForTerm, type PaletteRowFlags, type TaggedSearchResult } from "./paletteSearch";
import { buildCommands, featuredCommands } from "../commands/registry";
import { isCommandQuery, normalizeText, searchCommands, type CommandMatch } from "../commands/search";
import type { CommandActions, CommandContext, CommandIcon, CommandSpace, PaletteCommand, SpacePickPurpose } from "../commands/types";

interface SearchModalProps {
    opened: boolean;
    onClose: () => void;
    /** Opens the keyboard help (the "Комбінації клавіш" command). */
    onShortcuts: () => void;
}

/** Plain-text pieces with [start, end) ranges wrapped in <mark>. Ranges are clamped; overlapping ones are skipped. */
function markRanges(text: string, ranges: [number, number][]): ReactNode[] {
    const parts: ReactNode[] = [];
    let cursor = 0;
    for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
        const from = Math.max(start, cursor);
        const to = Math.min(end, text.length);
        if (to <= from) continue;
        if (from > cursor) parts.push(text.slice(cursor, from));
        parts.push(
            <mark key={from} className="palette-mark">
                {text.slice(from, to)}
            </mark>,
        );
        cursor = to;
    }
    if (cursor < text.length) parts.push(text.slice(cursor));
    return parts;
}

/**
 * Client-side fallback when the server sent no highlight offsets: wraps every query word in <mark>.
 * Built from React nodes, never from HTML. Skipped when lowercasing changes the length (offsets would drift).
 */
function highlight(text: string, query: string): ReactNode[] {
    const needles = [...new Set(query.toLocaleLowerCase("uk").split(/\s+/).filter(Boolean))];
    const lower = text.toLocaleLowerCase("uk");
    if (needles.length === 0 || lower.length !== text.length) return [text];

    const spans: [number, number][] = [];
    for (const needle of needles) {
        let at = lower.indexOf(needle);
        while (at !== -1) {
            spans.push([at, at + needle.length]);
            at = lower.indexOf(needle, at + needle.length);
        }
    }
    return markRanges(text, spans);
}

/**
 * A hit's excerpt for a palette row: without the title it starts with (as in the feed). The server's highlight ranges
 * move with the text; when none is left in it, the query words are marked instead.
 */
function hitSnippet(hit: SearchHit, term: string): ReactNode {
    const { text, cut } = cutTitlePrefix(hit.snippet ?? "", hit.title);
    if (!text) return undefined;
    const ranges = shiftRanges(hit.highlights ?? [], cut, text.length);
    return ranges.length > 0 ? markRanges(text, ranges) : highlight(text, term);
}

/** Icons of the commands, by kind. Same size and stroke as the page rows. */
const COMMAND_ICONS: Record<CommandIcon, ReactNode> = {
    page: <IconFilePlus size={16} stroke={1.8} />,
    space: <IconLayoutGrid size={16} stroke={1.8} />,
    home: <IconHome size={16} stroke={1.8} />,
    proposals: <IconGitPullRequest size={16} stroke={1.8} />,
    stale: <IconClockExclamation size={16} stroke={1.8} />,
    ai: <IconSparkles size={16} stroke={1.8} />,
    admin: <IconSettings size={16} stroke={1.8} />,
    sun: <IconSun size={16} stroke={1.8} />,
    moon: <IconMoon size={16} stroke={1.8} />,
    system: <IconDeviceDesktop size={16} stroke={1.8} />,
    keyboard: <IconKeyboard size={16} stroke={1.8} />,
    help: <IconBook size={16} stroke={1.8} />,
    logout: <IconLogout size={16} stroke={1.8} />,
};

/** One selectable row. */
interface PaletteItem extends PaletteRowFlags {
    key: string;
    tile: ReactNode;
    tileClass?: string;
    rowClass?: string;
    /** Text, or text with a page's emoji in front of it. */
    title: ReactNode;
    space?: string;
    /** Right-hand keys of a command; shown instead of the space label. */
    trailing?: ReactNode;
    snippet?: ReactNode;
    onRun: () => void;
}

interface PaletteSection {
    key: string;
    label?: string;
    count?: number;
    items: PaletteItem[];
    /** Index of the first item in the flat, keyboard-ordered list. */
    start: number;
}

/** The commands listed above the pages when a query is typed. */
const TOP_COMMANDS = 3;

/**
 * The command palette (Ctrl K): commands, page search and recent pages in one list.
 * Empty query: the "Дії" group, recently viewed and starred pages. A query: up to three matching commands above the page
 * results (server search: highlights, typo suggestion, total, time). A query starting with ">" lists commands only, and
 * "Створити сторінку" without a space in view opens a list of spaces to pick from.
 * Arrow keys + Enter to run, Tab asks WikiRazom AI, Esc closes. The highlight starts on a strong row (a page result or a
 * command matched by its start), never on the AI row or on logout.
 */
export function SearchModal({ opened, onClose, onShortcuts }: SearchModalProps) {
    const ui=useText();
    const navigate = useNavigate();
    const location = useLocation();
    const listId = useId();
    const [query, setQuery] = useState("");
    const [spaceId, setSpaceId] = useState<string | null>(null);
    // The last server answer, tagged with the query and space it was asked for.
    const [result, setResult] = useState<TaggedSearchResult | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // null: the default highlight (see defaultRowIndex). Set once the person moves the highlight.
    const [cursor, setCursor] = useState<number | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const aiStatusOn = useAiStatus().enabled;
    const aiPalette = useAiFeature("featurePalette");
    const aiPanel = useAiFeature("featurePanel");
    const aiEnabled = aiStatusOn && aiPalette;
    // The question sent to WikiRazom AI; null while the palette shows ordinary results.
    const [aiQuestion, setAiQuestion] = useState<string | null>(null);
    // A space picker that a command opened (create a page while no space is in view); null for the normal palette.
    const [picker, setPicker] = useState<SpacePickPurpose | null>(null);
    // The dialogs that commands open. They sit here, not in the palette body, so they stay open after the palette closes.
    const [createPageSpace, setCreatePageSpace] = useState<string | null>(null);
    const [createSpaceOpened, createSpaceHandlers] = useDisclosure(false);

    // Empty-query lists. A failed recently-viewed request (backend not ready) just hides its section.
    const recent = useAsync(opened ? () => discovery.recentlyViewed(6) : null, [opened]);
    const favorites = useFavorites();
    const spaces = useAsync(opened ? () => api.listSpaces() : null, [opened]);
    const me = useMe();
    const { logout } = useAuth();
    const { space: currentSpace, bumpTree } = useSpaceContext();
    const { colorScheme, setColorScheme } = useMantineColorScheme();
    const ai = useAiPanel();

    // Three modes: commands only (">"), the space picker, or the normal palette, which searches pages.
    const commandMode = isCommandQuery(query);
    const term = !commandMode && picker === null ? query.trim() : "";

    useEffect(() => {
        if (!opened) {
            setQuery("");
            setSpaceId(null);
            setResult(null);
            setError(null);
            setCursor(null);
            setAiQuestion(null);
            setPicker(null);
        }
    }, [opened]);

    useEffect(() => {
        if (!term) {
            setResult(null);
            setLoading(false);
            setError(null);
            return;
        }
        let stale = false;
        setLoading(true);
        // An error from the previous query does not describe this one.
        setError(null);
        const timer = window.setTimeout(() => {
            api.searchMeta(term, { limit: 20, spaceId: spaceId ?? undefined })
                .then((next) => {
                    if (stale) return;
                    setResult({ term, spaceId, data: next });
                    setCursor(null);
                    setError(null);
                })
                .catch((err: unknown) => {
                    if (!stale) setError(describeError(err));
                })
                .finally(() => {
                    if (!stale) setLoading(false);
                });
        }, 250);
        return () => {
            stale = true;
            window.clearTimeout(timer);
        };
    }, [term, spaceId]);

    const hasQuery = term.length > 0;
    // Hits and the suggestion come only from the answer for this term and space, so rows of an older query never show.
    const current = resultForTerm(result, term, spaceId);
    const hits: SearchHit[] = current?.hits ?? [];
    const suggestion = current?.suggestion ?? null;
    const spaceList: SpaceDto[] = spaces.data ?? [];
    // The empty palette: the default groups (featured commands, recent and starred pages).
    const browsing = !hasQuery && !commandMode && picker === null;

    // The command context: the route, the space in view (only on /s/ and /p/ routes), the person's rights and the actions.
    const inSpaceArea = location.pathname.startsWith("/s/") || location.pathname.startsWith("/p/");
    const commandSpaces: CommandSpace[] = spaceList.map((item) => ({ id: item.id, key: item.key, name: item.name, level: item.level }));
    const commandSpace: CommandSpace | null =
        inSpaceArea && currentSpace
            ? { id: currentSpace.id, key: currentSpace.key, name: currentSpace.name, level: currentSpace.level }
            : null;

    const signOut = async () => {
        try {
            await logout();
        } catch {
            // The local session is cleared regardless; the server cookie may already be gone.
        }
        navigate("/login", { replace: true });
    };

    const actions: CommandActions = {
        navigate: (to) => navigate(to),
        createPage: (id) => setCreatePageSpace(id),
        createSpace: () => createSpaceHandlers.open(),
        pickSpace: (purpose) => {
            // The picker starts with every space that allows editing: the query typed for the command does not filter it.
            setQuery("");
            setAiQuestion(null);
            setCursor(null);
            setPicker(purpose);
        },
        openShortcuts: () => onShortcuts(),
        openAi: () => ai.openWiki(),
        setColorScheme: (scheme) => setColorScheme(scheme),
        logout: () => void signOut(),
        startTour: () => startOnboarding("slides"),
    };
    const commandCtx: CommandContext = {
        path: location.pathname,
        space: commandSpace,
        spaces: commandSpaces,
        isAdmin: me.isAdmin,
        aiAvailable: aiStatusOn && aiPanel,
        colorScheme,
        actions,
    };
    const commands = buildCommands(commandSpaces);
    const commandMatches: CommandMatch[] = picker === null ? searchCommands(query, commands, commandCtx) : [];

    const openPage = (pageId: string) => {
        onClose();
        navigate(`/p/${pageId}`);
    };
    const askAi = () => {
        if (term) setAiQuestion(term);
    };
    const applySuggestion = (next: string) => {
        setAiQuestion(null);
        setQuery(next);
        setCursor(null);
    };
    const pickSpace = (next: string | null) => {
        setSpaceId(next);
        setCursor(null);
    };

    const runCommand = (command: PaletteCommand) => {
        if (command.run(commandCtx) === "done") onClose();
    };
    const commandRow = (command: PaletteCommand, weak: boolean): PaletteItem => ({
        key: `cmd-${command.id}`,
        command: true,
        weak,
        confirm: command.confirm,
        tile: COMMAND_ICONS[command.icon],
        tileClass: "is-command",
        title: command.label,
        trailing: command.shortcut ? (
            <span className="palette-keys" aria-hidden>
                {command.shortcut.map((key) => (
                    <kbd key={key} className="kbd-hint">
                        {key}
                    </kbd>
                ))}
            </span>
        ) : undefined,
        onRun: () => runCommand(command),
    });

    // The space picker lists the spaces where a page can be created, filtered by the text typed in the palette.
    const filterText = normalizeText(query);
    const pickItems: PaletteItem[] =
        picker === null
            ? []
            : spaceList
                  .filter((item) => atLeast(item.level, "edit") && normalizeText(item.name).includes(filterText))
                  .map((item) => ({
                      key: `pick-${item.id}`,
                      tile: <IconLayoutGrid size={16} stroke={1.8} />,
                      tileClass: "is-command",
                      title: `Простір «${item.name}»`,
                      space: item.key,
                      onRun: () => {
                          onClose();
                          setCreatePageSpace(item.id);
                      },
                  }));

    // One rule for every page row: the page's emoji takes the tile (the fallback glyph has none), and the title is plain text.
    const pageItem = (item: DiscoveryItem, prefix: string, fallback: ReactNode, tileClass?: string): PaletteItem => ({
        key: `${prefix}-${item.pageId}`,
        tile: item.icon ? <PageEmoji icon={item.icon} /> : fallback,
        tileClass,
        title: item.title || ui("Без назви","Untitled"),
        space: item.spaceKey,
        snippet: stripTitlePrefix(item.excerpt, item.title) || undefined,
        onRun: () => openPage(item.pageId),
    });

    const inChosenSpace = <T extends DiscoveryItem>(items: T[]): T[] => (spaceId ? items.filter((item) => item.spaceId === spaceId) : items);
    const recentItems = inChosenSpace(recent.data ?? []).slice(0, 6);
    const favoriteItems = inChosenSpace(favorites.items).slice(0, 6);

    // Sections in display order. Item indexes run through all sections, so arrow keys cross section borders.
    const draft: Omit<PaletteSection, "start">[] = [];
    if (picker !== null) {
        if (pickItems.length > 0) draft.push({ key: "pick", label: "Оберіть простір", count: pickItems.length, items: pickItems });
    } else if (commandMode) {
        if (commandMatches.length > 0) {
            draft.push({
                key: "commands",
                label: "Команди",
                count: commandMatches.length,
                items: commandMatches.map((match) => commandRow(match.command, match.weak)),
            });
        }
    } else if (hasQuery) {
        const topCommands = commandMatches.slice(0, TOP_COMMANDS);
        if (topCommands.length > 0) {
            draft.push({
                key: "commands",
                label: "Команди",
                count: topCommands.length,
                items: topCommands.map((match) => commandRow(match.command, match.weak)),
            });
        }
        if (aiEnabled && aiQuestion === null) {
            draft.push({
                key: "ai",
                items: [
                    {
                        key: "ai",
                        ai: true,
                        tile: <IconSparkles size={16} stroke={1.8} />,
                        tileClass: "is-ai",
                        rowClass: "palette-hit-ai",
                        title: "Запитати WikiRazom AI",
                        space: "Tab",
                        snippet: `«${term}»: відповідь з посиланнями на сторінки вікі`,
                        onRun: askAi,
                    },
                ],
            });
        }
        if (suggestion && suggestion !== term) {
            draft.push({
                key: "suggestion",
                items: [
                    {
                        key: "suggestion",
                        tile: <IconZoomQuestion size={16} stroke={1.8} />,
                        title: `Можливо, ви мали на увазі «${suggestion}»`,
                        snippet: "Enter або клік — шукати саме так",
                        onRun: () => applySuggestion(suggestion),
                    },
                ],
            });
        }
        if (hits.length > 0) {
            draft.push({
                key: "hits",
                label: ui("Сторінки","Pages"),
                count: hits.length,
                items: hits.map((hit) => ({
                    key: `hit-${hit.pageId}`,
                    // A page with an icon shows its emoji where the document glyph would be.
                    tile: hit.icon ? <PageEmoji icon={hit.icon} /> : <IconFileText size={16} stroke={1.8} />,
                    title: hit.title || ui("Без назви","Untitled"),
                    space: hit.spaceKey,
                    snippet: hitSnippet(hit, term),
                    onRun: () => openPage(hit.pageId),
                })),
            });
        }
    } else {
        // Featured commands are listed but never the default highlight: Enter on an empty palette still opens the last page.
        const featured = featuredCommands(commands, commandCtx);
        if (featured.length > 0) draft.push({ key: "actions", label: "Дії", items: featured.map((command) => commandRow(command, true)) });
        if (recentItems.length > 0) {
            draft.push({
                key: "recent",
                label: "Нещодавно переглянуті",
                count: recentItems.length,
                items: recentItems.map((item) => pageItem(item, "recent", <IconHistory size={16} stroke={1.8} />)),
            });
        }
        if (favoriteItems.length > 0) {
            draft.push({
                key: "favorites",
                label: ui("Обране","Favorites"),
                count: favoriteItems.length,
                items: favoriteItems.map((item) => pageItem(item, "favorite", <IconStarFilled size={15} />, "is-star")),
            });
        }
    }

    let offset = 0;
    const sections: PaletteSection[] = draft.map((section) => {
        const start = offset;
        offset += section.items.length;
        return { ...section, start };
    });
    const flat = sections.flatMap((section) => section.items);
    const rowCount = flat.length;
    // Until the person moves the highlight, the default row is active; the AI row and logout are never the default.
    // A cursor can outlive a shorter list for one render; clamp instead of pointing at a missing row.
    const active = cursor === null ? defaultRowIndex(flat) : Math.min(cursor, Math.max(rowCount - 1, 0));

    // Keep the highlighted row visible while moving through a long result list with the keyboard.
    useEffect(() => {
        const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
        row?.scrollIntoView?.({ block: "nearest" });
    }, [active]);

    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Tab" && aiEnabled && hasQuery && !event.shiftKey) {
            event.preventDefault();
            askAi();
            return;
        }
        if (aiQuestion !== null) return;
        if (rowCount === 0) return;
        if (event.key === "ArrowDown") {
            event.preventDefault();
            setCursor(Math.min(active + 1, rowCount - 1));
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setCursor(Math.max(active - 1, 0));
        } else if (event.key === "Enter") {
            event.preventDefault();
            const row = flat[active];
            if (row && enterMayRun(row, cursor !== null, loading)) row.onRun();
        }
    };

    const optionId = (index: number) => `${listId}-${index}`;

    const renderRow = (item: PaletteItem, index: number) => {
        const isActive = index === active;
        return (
            <button
                key={item.key}
                id={optionId(index)}
                data-index={index}
                type="button"
                role="option"
                aria-selected={isActive}
                tabIndex={-1}
                onMouseMove={() => {
                    if (!isActive) setCursor(index);
                }}
                onClick={item.onRun}
                className={`palette-hit${item.rowClass ? ` ${item.rowClass}` : ""}${isActive ? " is-active" : ""}`}
            >
                <span className={`palette-hit-tile${item.tileClass ? ` ${item.tileClass}` : ""}`} aria-hidden>
                    {item.tile}
                </span>
                <span className="palette-hit-body">
                    <span className="palette-hit-head">
                        <span className="palette-hit-title">{item.title}</span>
                        {item.trailing ?? (item.space && <span className="palette-hit-space">{item.space}</span>)}
                    </span>
                    {item.snippet && <span className="palette-hit-snippet">{item.snippet}</span>}
                </span>
            </button>
        );
    };

    const emptyPending = browsing && recent.loading && recent.data === undefined;
    const resultsReady = !loading && current !== null;
    const pageAnnouncement = paletteAnnouncement({ term, loading, error, total: current?.total ?? null });
    const commandAnnouncement =
        picker === null && commandMatches.length > 0
            ? `${commandMatches.length} ${pluralUk(commandMatches.length, "команда", "команди", "команд")}`
            : "";
    const pickAnnouncement = picker !== null ? `${pickItems.length} ${pluralUk(pickItems.length, "простір", "простори", "просторів")}` : "";
    const announcement = [commandAnnouncement, pageAnnouncement, pickAnnouncement].filter(Boolean).join(". ");

    const placeholder =
        picker !== null
            ? "Фільтр просторів…"
            : commandMode
              ? "Команди…"
              : aiEnabled
                ? "Пошук, команди, AI…"
                : "Пошук або команда…";

    // Modal.Root instead of Modal: only Modal.Content takes aria-label, and that label names the dialog. With no title and
    // no close button, the layout is the same as Modal renders for this palette.
    return (
        <>
            <Modal.Root opened={opened} onClose={onClose} size={640} padding={0} radius="lg" centered={false} yOffset="12dvh">
                <Modal.Overlay />
                <Modal.Content radius="lg" aria-label="Пошук і команди">
                    <Modal.Body>
                        <div className="palette">
                            <VisuallyHidden role="status" aria-live="polite">
                                {announcement}
                            </VisuallyHidden>
                            <div className="palette-input">
                                <span className="palette-input-icon" aria-hidden>
                                    {loading ? <Loader size={16} /> : <IconSearch size={18} stroke={1.8} />}
                                </span>
                                <TextInput
                                    variant="unstyled"
                                    data-autofocus
                                    placeholder={placeholder}
                                    value={query}
                                    onChange={(event) => {
                                        setQuery(event.currentTarget.value);
                                        setAiQuestion(null);
                                        setCursor(null);
                                    }}
                                    onKeyDown={onKeyDown}
                                    aria-label="Пошук сторінок і команд"
                                    role="combobox"
                                    aria-autocomplete="list"
                                    aria-expanded={aiQuestion === null && rowCount > 0}
                                    aria-controls={listId}
                                    aria-activedescendant={aiQuestion === null && rowCount > 0 ? optionId(active) : undefined}
                                    classNames={{ input: "palette-field" }}
                                    autoComplete="off"
                                />
                            </div>

                            {aiQuestion === null && picker === null && !commandMode && spaceList.length > 0 && (
                                <div className="palette-chips" role="group" aria-label="Простір для пошуку">
                                    <button type="button" className="palette-chip" aria-pressed={spaceId === null} onClick={() => pickSpace(null)}>
                                        Усі простори
                                    </button>
                                    {spaceList.map((space) => (
                                        <button
                                            key={space.id}
                                            type="button"
                                            className="palette-chip"
                                            aria-pressed={spaceId === space.id}
                                            onClick={() => pickSpace(space.id)}
                                        >
                                            {space.name}
                                        </button>
                                    ))}
                                </div>
                            )}

                            <ScrollArea.Autosize mah="min(60dvh, 460px)" type="auto" className="palette-body" offsetScrollbars>
                                {aiQuestion !== null && (
                                    <div className="palette-ai">
                                        <button type="button" className="palette-ai-back" onClick={() => setAiQuestion(null)}>
                                            <IconArrowLeft size={14} aria-hidden /> До результатів пошуку
                                        </button>
                                        <AiPaletteAnswer question={aiQuestion} onNavigate={onClose} />
                                    </div>
                                )}

                                {aiQuestion === null && picker !== null && (
                                    <button type="button" className="palette-ai-back" onClick={() => setPicker(null)}>
                                        <IconArrowLeft size={14} aria-hidden /> До команд
                                    </button>
                                )}

                                {aiQuestion === null && error && (
                                    <Text size="sm" c="red" px="md" py="md">
                                        {error}
                                    </Text>
                                )}

                                {aiQuestion === null && !error && emptyPending && (
                                    <div style={{ padding: "12px 12px 8px" }}>
                                        <LoadingLines rows={3} />
                                    </div>
                                )}

                                {aiQuestion === null && !error && browsing && !emptyPending && rowCount === 0 && (
                                    <div className="palette-hint">
                                        <IconSearch size={20} stroke={1.6} aria-hidden />
                                        <Text size="sm" c="var(--app-text-muted)">
                                            {aiEnabled
                                                ? "Введіть назву, фрагмент тексту, код задачі або запитання. Tab — запитати WikiRazom AI"
                                                : "Почніть вводити назву сторінки або команду. Префікс > показує лише команди"}
                                        </Text>
                                    </div>
                                )}

                                {aiQuestion === null && !error && hasQuery && !loading && rowCount === 0 && (
                                    <div className="ill-compact">
                                        <EmptyState
                                            illustration={<NoResultsIllustration size={96} />}
                                            title="Нічого не знайдено"
                                            description="Спробуйте інші слова або коротший запит."
                                        />
                                    </div>
                                )}

                                {aiQuestion === null && commandMode && rowCount === 0 && (
                                    <div className="ill-compact">
                                        <EmptyState
                                            title="Команду не знайдено"
                                            description="Спробуйте інші слова. Без префікса > поле шукає сторінки."
                                        />
                                    </div>
                                )}

                                {aiQuestion === null && picker !== null && rowCount === 0 && (
                                    <div className="ill-compact">
                                        <EmptyState
                                            title="Немає підходящого простору"
                                            description="Сторінки можна створювати лише в просторах, де у вас є право редагування."
                                        />
                                    </div>
                                )}

                                {aiQuestion === null && rowCount > 0 && (
                                    <div className="palette-group" role="listbox" id={listId} aria-label="Результати пошуку" ref={listRef}>
                                        {sections.map((section) => (
                                            <div key={section.key} className="palette-section">
                                                {section.label && (
                                                    <div className="palette-group-label" aria-hidden>
                                                        {section.label}
                                                        {section.count !== undefined && <span className="palette-group-count">{section.count}</span>}
                                                    </div>
                                                )}
                                                {section.items.map((item, index) => renderRow(item, section.start + index))}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </ScrollArea.Autosize>

                            <div className="palette-footer">
                                <span className="palette-key">
                                    <kbd className="kbd-hint">
                                        <IconArrowUp size={11} aria-hidden />
                                    </kbd>
                                    <kbd className="kbd-hint">
                                        <IconArrowDown size={11} aria-hidden />
                                    </kbd>
                                    навігація
                                </span>
                                <span className="palette-key">
                                    <kbd className="kbd-hint">
                                        <IconCornerDownLeft size={11} aria-hidden />
                                    </kbd>
                                    відкрити
                                </span>
                                {aiEnabled && !commandMode && picker === null && (
                                    <span className="palette-key">
                                        <kbd className="kbd-hint">Tab</kbd>
                                        запитати AI
                                    </span>
                                )}
                                {!commandMode && picker === null && (
                                    <span className="palette-key">
                                        <kbd className="kbd-hint">&gt;</kbd>
                                        лише команди
                                    </span>
                                )}
                                <span className="palette-key">
                                    <kbd className="kbd-hint">Esc</kbd>
                                    закрити
                                </span>
                                {resultsReady && current && aiQuestion === null && picker === null && !commandMode && (
                                    <span className="palette-meta">
                                        {`${current.total} ${pluralUk(current.total, "результат", "результати", "результатів")} · ${current.tookMs} мс`}
                                    </span>
                                )}
                            </div>
                        </div>
                    </Modal.Body>
                </Modal.Content>
            </Modal.Root>

            <CreatePageModal
                opened={createPageSpace !== null}
                onClose={() => setCreatePageSpace(null)}
                spaceId={createPageSpace ?? ""}
                parentId={null}
            />
            <SpaceFormModal
                opened={createSpaceOpened}
                onClose={createSpaceHandlers.close}
                onSaved={(space) => {
                    createSpaceHandlers.close();
                    bumpTree();
                    navigate(`/s/${space.key}`);
                }}
            />
        </>
    );
}
