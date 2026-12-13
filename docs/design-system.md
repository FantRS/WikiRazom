# WikiRazom design system

Target feel: a premium B2B product (Linear, Notion, Atlassian Cloud). Calm, dense but airy, hairline borders instead of heavy shadows, one accent colour, perfect alignment, no visual noise.

## Foundations (already implemented, do not change)

- `web/src/theme.ts`: Mantine theme. Primary colour `brand` (iris violet-blue). Use `color="brand"`, never `indigo`. Neutral grey is retuned. Font sizes: xs 12, sm 13, md 14 (default UI), lg 16, xl 18.
- `web/src/styles.css`: tokens. Use them in CSS and inline styles:
  - surfaces: `--app-bg` (page), `--app-surface` (cards, panels), `--app-surface-raised` (menus, modals), `--app-surface-sunken` (wells, code, table headers)
  - borders: `--app-border` (hairline), `--app-border-strong` (inputs, hover)
  - text: `--app-text`, `--app-text-muted` (secondary), `--app-text-faint` (meta, captions)
  - states: `--app-hover`, `--app-active`, `--app-active-text`, `--app-accent`, `--app-accent-soft`, `--app-focus`
  - widths: `--app-content-width` 1120px, `--app-reading-width` 760px
  - Text colour props: `c="var(--app-text-muted)"` instead of `c="dimmed"` for secondary text; `c="var(--app-text-faint)"` for meta.
- `web/src/components/Common.tsx` primitives. Every screen must be built from them:
  - `<AppPage width="default|narrow|wide">`: page container with gutters (the shell has zero padding now). EVERY route page's root must be AppPage.
  - `<PageHeader eyebrow title description icon actions />`: top of every screen.
  - `<Surface title action flush>`: bordered panel; with `flush`, put `<ListRow>` items inside (hairline separators, hover).
  - `<StatCard label value hint icon to />`, `<EmptyState title description action icon bordered />`, `<ErrorAlert />`, `<LoadingLines />`, `<LoadingCards />`, `<ConfirmModal />`.
- CSS classes: `.card-interactive` / `.space-card` (clickable card), `.meta-dot` (· separator before an inline meta item), `.kbd-hint`.
- `BrandMark` in `components/BrandMark.tsx`; `SpaceIcon` in `components/SpaceIcon.tsx`.
- `ActorAvatar` in `components/ActorAvatar.tsx` (styles in `styles/agents.css`): who acted, at a glance. A person is a circle with initials in one of six soft tones; an agent is a rounded square with a robot icon in one of eight tones (`--agent-N-bg/-fg/-ring`). The tone is a hash of the actor id, so one agent keeps its colour on every screen. Sizes `xs` 16, `sm` 20, `md` 28, `lg` 36 px. Use `ActorName` (in `Badges.tsx`) for a name with its avatar; pass `avatar={false}` when the row already shows one, and `tooltip={null}` on `ActorAvatar` when the name is printed next to it.

## Text levels

Three text levels, each with a fixed size and weight. They must stay visibly apart on every surface. Check the numbers with `node web/scripts/contrast.mjs` (WCAG 2.x against `--app-bg`, `--app-surface`, `--app-surface-raised` and `--app-surface-sunken`; the script exits with code 1 when a target is missed).

| Level | Token | Light theme | Dark theme | Size / weight | Use for |
| --- | --- | --- | --- | --- | --- |
| Primary | `--app-text` | `#1a1d26` (15.3–16.8:1) | `#e4e6eb` (13.3–15.1:1) | 14px / 400; titles 650–700 | Body text, titles, values, input text. Target 12:1 |
| Muted | `--app-text-muted` | `#555c6b` (6.1–6.7:1) | `#9aa0ad` (6.4–7.2:1) | 13px / 400 | Descriptions, subtitles under titles, empty-state text. Target 5.5:1 |
| Faint | `--app-text-faint` | `#666d7c` (4.7–5.2:1) | `#868c9b` (5.0–5.6:1) | 12px / 500 | Meta rows only: author, time, counts, card footers, captions. Target 4.5:1 |

Muted and faint are at least 0.8 contrast units apart on every surface (light 1.4–1.5, dark 1.4–1.6). Do not use faint for text the reader needs to read or act on.

## Rules

1. Spacing scale only: 4, 8, 12, 16, 24, 32, 48 px. Mantine `gap`/`p`: xs 8, sm 12, md 16, lg 24, xl 32.
2. Typography: page title via PageHeader (26px/700). Section titles 14px/650 (Surface title). Body 14px. Meta 12-13px faint. Never use `Title order={2}` ad hoc for page titles.
3. Borders over shadows. Cards: `withBorder`, no shadow; shadow only on hover for clickable cards (`.card-interactive`) and on floating layers (menus, modals).
4. Buttons: one primary (filled brand) action per view; secondary actions `variant="default"`; tertiary `variant="subtle" color="gray"`. Icon buttons are ActionIcon (default subtle gray) with a Tooltip and an aria-label. Sizes `sm` in toolbars, `md` in forms.
5. Badges: `variant="light"`, size `sm`; status colours: green ok/accepted, orange needs attention/stale, red rejected/danger, gray neutral, brand for the user's level.
6. Tables: Mantine Table with `verticalSpacing="sm"`, `highlightOnHover`, inside a flush Surface; header row on `--app-surface-sunken`.
7. Empty, loading and error states for every async block: LoadingLines/LoadingCards, EmptyState (with a fitting Tabler icon), ErrorAlert.
8. Icons: Tabler, size 16 in buttons/menus, 17-18 in nav, stroke default. Do not mix sizes within a row.
9. Forms: labels above inputs, `description` for hints, 16px vertical rhythm, actions right-aligned at the bottom (Cancel default, Confirm primary).
10. Motion: 100-160ms ease on hover states only; respect `prefers-reduced-motion` (handled globally).
11. Dark mode must look as good as light: never hardcode #fff/#000 or grey hex values; use tokens.
12. Responsiveness: works at 375px wide (no horizontal scroll); action groups wrap; tables scroll inside their Surface.
13. Ukrainian copy: sentence case, short, no exclamation marks, consistent terms (простір, сторінка, пропозиція, агент, токен).
14. Accessibility: every icon-only control has aria-label; focus visible; contrast AA; headings in order.
