# Catalyx web UI: design guide

Calm, dense, refined: thin borders instead of shadows, small type, VF Red only for accents, primary
actions and active states. `../styles.css` imports these files in cascade order; every rule lives here.

| File | Holds | Screens (owner) |
| --- | --- | --- |
| `tokens.css` | Every variable, for day and night | all (foundation) |
| `base.css` | Reset, type, buttons, inputs, forms, tables, utilities | all (foundation) |
| `components.css` | What `ui.tsx` renders and the shared parts below | all (foundation) |
| `shell.css` | Sidebar, top bar, content area, admin console marks, user menu | `App.tsx`, the menu of `account.tsx` |
| `landing.css` | Landing page and manifesto, own fixed dark palette, 15px type | `App.tsx` |
| `home-chat.css` | Home, Chats, Approvals, Deploys | `preview/chat.tsx`, `preview/work.tsx`, `home-glance.tsx` |
| `workspaces.css` | Workspaces | `workspaces.tsx` |
| `tokens-playground.css` | Access tokens, Playground | `credentials.tsx`, `playground.tsx` |
| `console.css` | Platform overview, Console → Workspaces, platform previews | `admin.tsx`, `console-workspaces.tsx`, `console/`, `preview/platform.tsx` |
| `systems.css` | Systems | `systems.tsx` |

Rules: colours, sizes and radii only through the tokens; a component's media queries stay in its file
(breakpoints 1100 / 960 / 760 phone shell / 600px); keep every `data-testid`; a rule used by two
screens moves to `components.css`.

Icons: only from `icons.tsx` (Lucide, 18px and line weight 1.75 by default); pass `width`/`height` for
another size: 16 in the sidebar and in buttons, 14 in small buttons and inline marks, 18–20 in tiles and
empty states (`.kind-icon` sets 15 itself). Product logos: `SystemLogo`, `ToolLogo`, `BrandLogo` from
`logos.tsx`, one colour (`currentColor`), same sizes; never a coloured or redrawn logo (D72).

## Tokens (`tokens.css`)

- Colour: `--bg` page, `--surface` cards/inputs, `--surface-2` insets and hover, `--surface-3` pressed,
  `--sidebar-bg`, `--border`, `--border-strong`, `--text`, `--muted`, `--subtle`; accent `--accent`,
  `--accent-hover`, `--accent-soft`, `--accent-text`, `--on-accent`; status `--ok`, `--ok-dot`,
  `--ok-soft`, `--busy`, `--busy-dot`, `--busy-soft`, `--bad`, `--bad-soft`; `--code-bg`, `--code-text`.
- Space (4px grid): `--space-1` 4, `-2` 8, `-3` 12, `-4` 16, `-5` 20, `-6` 24, `-8` 32, `-10` 40, `-12` 48.
  Gap between a screen's blocks: `--space-4` (`.stack`); inside a card: `--space-3`.
- Radii: `--radius-xs` 4 (tags, code), `--radius-sm` 6 (buttons, inputs), `--radius` 8 (cards, tables),
  `--radius-lg` 12 (dialogs, the Home task box), `--radius-full`.
- Type: `--text-2xs` 10.5 (badges), `--text-xs` 11.5, `--text-sm` 12.5 (secondary),
  `--text-base` 13.5 (the app), `--text-md` 14.5 (card/section titles), `--text-lg` 16 (key figures),
  `--text-xl` 21 (page title), `--text-2xl` 26 (the Home greeting only; nothing else is larger). `--weight-normal|medium|semibold`,
  `--leading-tight|--leading`, `--font-sans`, `--font-mono`. `1rem` is 14px; prefer the tokens.
- Controls: `--control-sm` 28, `--control` 32, `--control-lg` 38 (heights); on touch screens
  (`pointer: coarse`) 36, 40, 44, and menu and picker rows 40.
- Layout: `--sidebar-w` 224, `--topbar-h` 48, `--content-max` 1200 (centred), `--page-pad` 24 (16 on phones).
- Elevation: `--shadow-xs`, `--shadow` (barely there), `--shadow-hover`, `--shadow-pop` (menus, toasts),
  `--focus-ring` (box-shadow of a focused control), `--ease` (transition time).

## Components (`ui.tsx`)

| Component | Props | Use |
| --- | --- | --- |
| `PageHead` | `title`, `text?`, `actions?` | Once at the top of a screen; small buttons (`btn-sm`) as actions |
| `Section` | `title`, `text?`, `actions?`, `testId?` | A titled part without a frame |
| `Toolbar` | `children`, `end?` | Filters left, actions right, above a table |
| `Card` | `title`, `icon?`, `actions?`, `footer?`, `flush?`, `testId?` | Framed block; `flush` for a table inside |
| `Stats` + `Stat` | `icon?`, `label`, `value`, `hint?` | One stat strip per screen; text values in `.stat-big` |
| `KeyValue` | `items: {label, value, testId?}[]` | Facts with hairlines (`.props` is the plain two-column list) |
| `Segmented` | `label`, `value`, `options: {value, label, count?, warn?, testId?}[]`, `onChange` | Tabs/filters (`.seg`); `warn` colours a count that needs a look |
| `FormPanel` | `title`, `text?`, `onClose`, `id?`, `testId?`, `closeLabel?` | A form that opens in the page above its list (new token, notebook, team, plan) |
| `Picker` | `label`, `value`, `options: {value, label, hint?, group?, mark?, testId?}[]`, `onChange`, `icon?`, `testId?` | Choose one of many: a button with a searchable menu; `Segmented` up to 5 choices |
| `Overflow` | `items`, `max?` (2) | The first tags of a cell, then "+N" with the rest in its title |
| `Banner` | `tone?`, `icon?`, `action?`, `testId?` | One-line message; tones `ok busy idle bad` |
| `EmptyState` | `title`, `icon?`, `actions?`, `inline?`, `testId?` | Nothing to show; `inline` inside a card |
| `Status` | `value` | Health pill ("ok" reads Healthy) |
| `StateDot`, `StatePill` | `tone`, `children` | A state in a row; the pill where it must stand out |
| `Tag`, `Meter`, `Avatar`, `Skeleton` | `children` / `value, warn?` / `name, large?` / `width?` | Small marks |
| `ResultView` | `result`, `testId`, `collapsed?` | An API answer |
| `PreviewNote`, `PreviewButton`, `PreviewToast` | as before | Preview screens (D38) |

## Lists (`ui.tsx`)

Every list of things that grows (tokens, notebooks, members, workspaces, plans, exceptions, deletion
requests, audit, systems) is built from the same parts, so it searches, filters, sorts and pages the
same way. The parts show themselves only when the list is long enough: three rows get no toolbar.

| Part | What it does |
| --- | --- |
| `useList(all, {key, text?, filters?, initial?, order?, sorts?, page?})` | The state: search text, filter, sort, how many rows show. Returns `rows`, `total`, `matched`, `searchable`, `filterable`, `narrowed`, `clear()`, `keep(key)`, `reset()` and what the parts below need |
| `ListBar` (`list`, `search?` placeholder, `searchTestId?`, `filterLabel?`, `children?` title, `end?` actions) | The row above the table: search box and filter with counts |
| `SearchBox` | Inside `ListBar`; "/" puts the cursor in it, Escape or the cross clears it |
| `SortTh` (`list`, `by`, `children`) | A column head that sorts (`aria-sort`); first click ascending, second descending, third back to the default order |
| `ListFoot` (`list`, `noun`, `children?`) | "1–25 of 60 tokens", *Show 25 more*, *Show all*; absent when everything shows |
| `NoMatches` (`list`, `noun`, `colSpan?`) | The search or filter found nothing: says so and offers to clear |
| `matches`, `by.text` / `num` / `date` / `all` / `desc`, `daysAway` | Search test, comparators, "in N days" for a date within two weeks |

Thresholds (`LIST`): a filter from 6 rows, search from 10, 25 rows a page; fewer than 10 hidden rows are
simply shown (no "show 3 more"). Below these a short list stays a plain table.

- **Default order = what needs a look first**, then newest: tokens Active first with *Ending soon*
  counted, notebooks yours → error → running, workspaces needing attention, down systems, deletion
  requests waiting longest. A filter option with a count of 0 may hide (`hideEmpty`).
- **Paging is "show more", never page numbers**: a row never moves to a page the person is not on.
  `list.keep(key)` after an action on a row (create, revoke, stop, change plan) keeps that row in view
  even when its new state is filtered out; `list.reset()` after create returns to the default view.
  Server-paged lists (the audit) pass `page: 0` and load older rows with the same foot.
- **A row is one height.** Free text (description, reason, e-mail) goes in `.clip` (one line, ellipsis,
  full text in `title`) inside a cell capped by `--clip-w`; several tags go through `Overflow`.
- **Long tables scroll inside** (`.tbl-wrap.tbl-scroll`, desktop): the head stays in view. Not for a
  table whose rows open details (Console → Workspaces).
- **Many things with detail fold**: more than 3 deletion requests show one line each and open on
  demand; a group of 10+ systems hides its not-installed rows behind one line; a strip of names is
  capped and ends in counts.
- No row selection or bulk actions: nothing uses them.
- Phones: `.tbl-cards` turns a table into cards (each `td` needs `data-label`).

## Classes

- Layout: `.stack` (column, 16px), `.stack-sm` (8px), `.row`, `.row-wrap`, `.spacer`, `.grid-2`, `.grid-3`
  (one column below 1100px), `.tiles` / `.tiles-4` with `.tile`.
- Buttons: `.btn` (32px) + `.btn-primary` | `.btn-ghost` | `.btn-quiet` | `.btn-danger` (or `.danger`
  beside a colour); `.btn-sm` (28px) in rows, toolbars and card heads; `.btn-block`; `.icon-btn`
  (`.icon-btn-sm`); `.link-btn`. One primary button per view.
- Forms: `label.field` (label above, 32px control, `small` = hint), `.form-grid` (3 columns; `.span-2`,
  `.span-all`), `.form-actions`, `fieldset.choices` > `.choice-list` > `label.choice`, `.cell-select`;
  outside a field: `.input`, `.select`, `.textarea`.
- Calm rows (base.css): in a `.tbl`, inline `code` is plain muted text; with a mouse, `.btn-ghost`
  (not `.btn-open`), `.cell-select` and `.btn-quiet.danger` show their frame or red only on the row's
  hover or focus. `StatePill` ok and idle are a dot and a word; busy and bad stay filled.
- `.row-click`: a row that opens with a click anywhere on it (`rowToggle` in `ui.tsx`, its button
  `data-row-toggle`). The command palette's styles (`.palette*`) are in `shell.css`.
- Tables: `.tbl-wrap` > `table.tbl` (36px rows, sentence-case heads); `.cell-main`, `.cell-action`,
  `.row-actions`, `.tbl-empty`, `tr.detail`, `.tbl-select` + `tr.selected`, `.tbl-inner`; `.tbl-scroll`,
  `.tbl-cards`, `.clip`, `.th-sort`, `.list-bar`, `.list-title`, `.list-foot`, `.no-matches`, `.soon`.
- Text: `.muted`, `.subtle`, `.small`, `.error`, `.warn-text`, `.mono`, `.mono-name`, `.num`, `.nowrap`,
  `.truncate`, `.sr-only`; `h4` is the small label (sentence case, like every label).
- Marks: `.pill.ok|.bad`, `.state.state-<tone>`, `.state-pill`, `.tag`, `.chip`, `.count`, `.pv-tag`,
  `.kind-icon`, `.dot`, `.meter`, `.usage`.
- Blocks: `.card` (`.card-head`, `.card-title`, `.card-actions`, `.card-body`, `.card-foot`,
  `.card-flush`), `.placeholder`, `.banner.banner-<tone>`, `.empty` (`.empty-icon`, `.empty-inline`),
  `.snippet`, `.steps`, `.section`, `.section-head`, `.section-title`, `.toolbar`, `.filters`,
  `.form-panel`, `.picker`, `.code-block`.
