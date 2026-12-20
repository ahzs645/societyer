# Design system

The shared building blocks for Societyer's interface: tokens, money, stat tiles,
statements, charts and the feedback primitives. Use these before writing a local
copy; reviewers will ask for the shared one.

## Conventions

- **Tokens only.** In SCSS, every colour, radius, duration, easing, font size and
  shadow comes from `token('name')`, which is validated at compile time against
  `$known-tokens` in `src/styles/_tokens.scss`. New tokens go in both themes of
  `src/theme/tokens.css` (if they are colours) and in `$known-tokens`. No raw hex,
  no new literal px font sizes, radii or durations.
- **No undefined CSS variables.** `npm run test:css-vars` fails on any `var(--x)`
  that nothing defines; its allowlist must stay empty. Inline `style={{}}` is for
  layout numbers only (widths, grid spans), never for themeable values.
- **Light, dark and phone.** Every surface works in both themes and at 390px
  (still usable at 320px, no horizontal page scroll), plus tablet and desktop.
  Touch targets are at least 40px on coarse pointers; keyboard focus is visible;
  `prefers-reduced-motion` is respected (the global rule in `_foundations.scss`
  handles most of it).
- **New styles live in a new partial** (`src/styles/_<area>.scss`) registered in
  `src/styles/index.scss` just before the final `@use "foundations";`.

## Tokens

| Group | Tokens | Use |
| --- | --- | --- |
| Money | `money-neutral`, `money-in`, `money-out`, `money-pending`, `variance-favourable`, `variance-unfavourable` (+ `-soft`) | Amount colour by meaning, never by sign. Usually reached through `<Money tone>` rather than directly. |
| Elevation | `elevation-1` (cards), `elevation-2` (popovers, tooltips, toasts, hovered cards), `elevation-3` (dialogs) | Shadows. Cards use the `surface-card` mixin. |
| Radius | `r-card` (12px: cards, modals, popovers), `r-xs`…`r-xl`, `r-pill` | |
| Motion | `motion-fade-fast`, `motion-fade`, `motion-fade-slow`, `motion-move-fast`, `motion-move`, `motion-move-slow`, `motion-panel`; easings `ease-fade`, `ease-move`, `ease-appear`, `ease-disappear`, `ease-panel` | Fades for colour/opacity, moves for position, panel for drawers. |
| Surfaces | `bg-hover-alpha`, `bg-active-alpha`, `bg-selected-alpha`, `border-alpha`, `border-alpha-strong`, `bg-frosted` | Hover/selected washes that work on any background. |
| Focus | `focus-ring-color`, `focus-ring-width`, `focus-ring-offset` | The global focus ring. |
| Data viz | `--dv-cat-1`…`--dv-cat-8`, `--dv-in`, `--dv-out`, `--dv-net`, `--dv-previous`, `--dv-average`, `--dv-grid`, `--dv-axis`, `--dv-label`, `--dv-track`, `--dv-selection`… | Chart colours, read by the chart kit in both themes. |
| Density | `row-h-compact`, `row-h-comfortable`, `opacity-disabled` | |

The type scale is `fs-xs` 13px, `fs-sm` 14px, `fs-md` 15px, `fs-lg` 18px, `fs-xl`
24px, `fs-xxl` 28px.

## Actions and sections

Use `Button` for actions and `card__head` with `card__title` for section
headings. Wrap header actions as a group when space runs out. Keep help
text close to its control and leave safety warnings visible in both views.

Standard actions, single-line inputs, selects and the outer edges of toolbar
controls share `control-h-action`. This gives 32px on desktop and 40px on
touch devices or screens up to 760px wide. Standard buttons extend their
touch area to 44px with `tap-area`. Leave at least 4px between adjacent
buttons. Icon buttons are square. The small variant reduces horizontal
padding. Dense row actions keep a compact icon with a larger touch area.
Give icon-only actions a stable accessible name.

Use `Segmented` for mutually exclusive choices within a page, such as Table
and Timeline. Keep those choices together, ahead of the page actions. The
selected choice has an accent outline and exposes `aria-pressed`. Arrow
keys, Home and End move focus. Space or Enter applies the choice. Use
`Tabs` to navigate between sections. Keep mobile tab and toggle labels
readable by scrolling longer rows horizontally.

## Money

`src/lib/money.ts` formats integer cents: `formatMoney(cents, { currency,
trimWholeCents, negativeStyle: "minus" | "parentheses", signDisplay })`,
`formatMoneyCompact`, `parseMoneyInput("1.5k" | "(300)" | "$1,250.50")` and
`budgetVariance(planned, actual, "expense" | "revenue")` (positive is always
favourable).

`<Money cents currency tone variant negativeStyle signDisplay trimWholeCents struck />`
(`src/components/Money.tsx`) renders every amount in tables, statements, totals
and stats: tabular digits, consistent sign and colour rules.

- `tone="auto"` (default) keeps amounts neutral; `in`/`out`/`pending` mark
  direction; `favourable`/`unfavourable` mark variances.
- `variant="hero"` de-emphasises cents for headline figures; `trimWholeCents`
  drops `.00` from whole amounts (stat tiles apply both themselves).
- Statements use `negativeStyle="parentheses"`.
- Right-align amount cells with `className="num"` on the `<td>`/`<th>`.

`money()` in `lib/format.ts` is the compact whole-dollar form for prose only.

## StatTile

`src/components/StatTile.tsx` is the one stat tile: an eyebrow `label`, a
ReactNode `value` (pass a `<Money cents currency />` for amounts),
optional `sub`, `tone` (colours the value), `icon`, `info` (an ⓘ popover),
`trend` (`{ value, direction, favourable, label }`, coloured by meaning) and
`href`/`onClick`/`pressed` to make the whole tile a link, button or toggle.
Render several inside `.stat-grid`. Do not hand-roll `.stat` markup.

A `<Money>` value is always drawn the tile's way, whatever variant the page
gave it: a whole amount without `.00` ("$630"), any other with small cents
("$2,549.12").

## Status pills

`src/components/StatusPill.tsx`: `<StatusPill meaning icon title>` colours a
status by what it means, from one map (`STATUS_MEANING_TONE`): draft (grey),
waiting (purple), open (blue), scheduled (turquoise), partial (amber),
overdue (red), paid (green), void (grey), declined (red), returned (orange).
Each record type maps its statuses to meanings once (`BILL_STATUS_MEANING`,
`INVOICE_STATUS_MEANING`, `CLAIM_STATUS_MEANING`, `STAGE_MEANING`, …); do not
pick a Badge tone for a finance status by hand.

## Record panel

`RecordPanel` (`src/platform/record-engine/record-panel/`) is the side panel
finance records open in: `kind` and `title`, `status`, Copy link and Expand,
the record's `menu` ("…"), Close; a body of `RecordPanelSection`s; a footer
with previous / next through the table's rows and the status-driven
`primaryAction` with up to two `secondaryActions`. Pages keep the record in
their own URL parameter and pass its id to the list (`openRecordId` on
`ObjectRecordTable` / `RecordListTable`), which opens rows straight into the
panel, marks the open row, steps through the rows (↑ / ↓, J / K) and offers a
`?` sheet of the list's keys. A panel with unsaved edits passes `beforeStep`
to stay put. Desktop: the inspector column (480px by default, resizable);
Expand covers the page area. Phones: a full-height sheet.

"New …" form drawers offer `SaveAndAddButton` and `useSaveAndAddShortcut`
(`src/components/SaveAndAddAnother.tsx`, ⌘⇧Enter): save, stay open, start a
blank one keeping the date (and the vendor, account or claimant).

## Tables

- **RecordTable** (`src/platform/record-engine/record-table/`) for record lists:
  views, filters, group by, export, range copy, preview panel. Currency and
  number fields right-align automatically. Lists backed by object metadata use
  `ObjectRecordTable`; lists whose rows are already in memory and whose columns
  are fixed in code use `RecordListTable` with a module-level
  `staticRecordTable(...)` definition.
- **ReportTable** (`src/components/ReportTable.tsx`) for financial statements:
  hierarchical rows (section → row → subtotal/total), several value columns,
  optional prior-period comparison with Δ and Δ%, collapsible sections and
  drilldown on any amount.
- **Plain report tables** (`table.table.table--report`, see
  `src/styles/_report-table.scss`) for statements, ledgers, documents and
  computed previews that are not record lists. Small ones can sort
  client-side with `useSortableRows(rows, accessors)` and
  `<SortableTh column sort onSort>` headers, which set `aria-sort`. Text sorts
  ascending first, amounts largest first, blanks last; a third click restores
  the original order.
- Dates in tables: the date column does it for you ("Mar 3" this year,
  "Mar 3, 2025" otherwise, the full date in the tooltip, by the
  organization's year). A cell a page draws itself uses `<TableDate value />`
  from the record engine; elsewhere `formatShortDate(value,
  organizationTodayISO(org))` with the full date in a `title`.
- Finance lists say which columns stay beside an open panel
  (`keepColumns` on `ObjectRecordTable`, `keepWhenPanelOpen` on a static
  field: the identifier, date, amount and status) and total their money
  columns (`sumColumns`, or `aggregate: "sum"`). Totals are per currency.
  Money columns are as wide as their widest amount; when a table is wider
  than its frame, the description narrows first, then other plain text.
- Amount filters offer "is between" (both bounds included).

## Charts

`src/components/charts` (import from a lazily loaded module below the fold):
`TimeSeriesChart`, `FlowBarChart` (money in/out), `BudgetBars`, `Sparkline`,
wrapped in `ChartCard`, with `ChartLegend` and `ChartTooltip`. Charts are plain
SVG, colour themselves from the `--dv-*` tokens, offer a "View as table" twin,
support keyboard reading and skip the draw-in under reduced motion.

## Interface views

Keep one source of truth for the selected record, section and filters in
[Simple and Advanced views](interface-views.md). Use `useInterfaceMode()`
for presentation. A view preference must never grant access, change the
record type or reset a draft.

- Put optional introductions in `PageHeader.description`. Simple view combines
  this text with `info` in one popover. Use `subtitle` for record details.
- Use `ContextHelp` for short explanations near a control. Give the button
  a meaningful label. Keep required input formats, warnings, consent,
  permission limits and the effects of irreversible actions visible.
- Keep longer procedures in the feature guide. Provide a direct way to reach
  secondary actions from Simple view.

## Feedback and guidance

- **`useUndoableAction`** (`src/hooks/useUndoableAction.ts`): run a reversible
  action immediately and offer Undo in the toast, instead of asking "Are you
  sure?". Keep `useConfirm` for actions with no inverse (permanent deletes,
  sends, signatures, filings).
- **`EmptyState`** (`components/ui.tsx`): `variant="default"` for a first-run
  empty list with a next action, `"filtered"` when filters hide everything
  (pass `onClearFilters` for a Clear filters button), `"caught-up"` when the
  work is done.
- **Spotlight** (`src/components/Spotlight.tsx`): a one-time coachmark pointing
  at a feature (`anchor` CSS selector) or rendered inline. Dismissal is
  remembered per user; only one tip shows at a time; anchored tips never show
  on phones. Point at stable `data-*` hooks, not styling classes.
- **`PageSkeleton`** / `PageLoading` for page loads, shaped like the page.

## Navigation and hints

- **Tooltip** (`src/components/Tooltip.tsx`) for icon-only buttons and links.
  Keep an `aria-label` on the control (the tooltip is visual only), and prefer
  it to a native `title=`. Leave `title=` for truncated text and
  non-interactive cells.
- **ShortcutHint** (`src/components/ShortcutHint.tsx`): platform-aware key chips
  (⌘ on Apple, Ctrl elsewhere) from the shortcut registry
  (`src/lib/shortcutsRegistry.ts`). Put one in a tooltip when the control has a
  shortcut: `<Tooltip content={<>Search <ShortcutHint id="commandPalette" tone="inverse" /></>}>`.
- **Breadcrumbs** (`src/components/Breadcrumbs.tsx`): the full trail on desktop,
  "← Parent" on phones. Page headers render them from the route identity, so
  detail pages should not add their own "← Back" links.
