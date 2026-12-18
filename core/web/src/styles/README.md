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
| `home-chat.css` | Home, Chats, Approvals, Deploys | `preview/chat.tsx`, `preview/work.tsx` |
| `workspaces.css` | Workspaces; at its top the parts Workspaces and Access tokens share (`.inline-panel`, `.tbl-cards`, `.code-block`) | `workspaces.tsx` |
| `tokens-playground.css` | Access tokens, Playground | `credentials.tsx`, `playground.tsx` |
| `console.css` | Platform overview, Console → Workspaces, platform previews | `admin.tsx`, `console-workspaces.tsx`, `console/`, `preview/platform.tsx` |
| `systems.css` | Systems | `systems.tsx` |

Rules: colours, sizes and radii only through the tokens; a component's media queries stay in its file
(breakpoints 1100 / 960 / 760 phone shell / 600px); keep every `data-testid`; a rule used by two
screens moves to `components.css`.

## Tokens (`tokens.css`)

- Colour: `--bg` page, `--surface` cards/inputs, `--surface-2` insets and hover, `--surface-3` pressed,
  `--sidebar-bg`, `--border`, `--border-strong`, `--text`, `--muted`, `--subtle`; accent `--accent`,
  `--accent-hover`, `--accent-soft`, `--accent-text`, `--on-accent`; status `--ok`, `--ok-dot`,
  `--ok-soft`, `--busy`, `--busy-dot`, `--busy-soft`, `--bad`, `--bad-soft`; `--code-bg`, `--code-text`.
- Space (4px grid): `--space-1` 4, `-2` 8, `-3` 12, `-4` 16, `-5` 20, `-6` 24, `-8` 32, `-10` 40, `-12` 48.
  Gap between a screen's blocks: `--space-4` (`.stack`); inside a card: `--space-3`.
- Radii: `--radius-xs` 4 (tags, code), `--radius-sm` 6 (buttons, inputs), `--radius` 8 (cards, tables),
  `--radius-lg` 12 (dialogs, the Home task box), `--radius-full`.
- Type: `--text-2xs` 10.5 (uppercase labels), `--text-xs` 11.5, `--text-sm` 12.5 (secondary),
  `--text-base` 13.5 (the app), `--text-md` 14.5 (card/section titles), `--text-lg` 16 (key figures),
  `--text-xl` 19 (page title; nothing is larger). `--weight-normal|medium|semibold`,
  `--leading-tight|--leading`, `--font-sans`, `--font-mono`. `1rem` is 14px; prefer the tokens.
- Controls: `--control-sm` 28, `--control` 32, `--control-lg` 38 (heights).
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
| `Segmented` | `label`, `value`, `options: {value, label, count?, testId?}[]`, `onChange` | Tabs/filters (`.seg`) |
| `Banner` | `tone?`, `icon?`, `action?`, `testId?` | One-line message; tones `ok busy idle bad` |
| `EmptyState` | `title`, `icon?`, `actions?`, `inline?`, `testId?` | Nothing to show; `inline` inside a card |
| `Status` | `value` | Health pill ("ok" reads Healthy) |
| `StateDot`, `StatePill` | `tone`, `children` | A state in a row; the pill where it must stand out |
| `Tag`, `Meter`, `Avatar`, `Skeleton` | `children` / `value, warn?` / `name, large?` / `width?` | Small marks |
| `ResultView` | `result`, `testId`, `collapsed?` | An API answer |
| `PreviewNote`, `PreviewButton`, `PreviewToast` | as before | Preview screens (D38) |

## Classes

- Layout: `.stack` (column, 16px), `.stack-sm` (8px), `.row`, `.row-wrap`, `.spacer`, `.grid-2`, `.grid-3`
  (one column below 1100px), `.tiles` / `.tiles-4` with `.tile`.
- Buttons: `.btn` (32px) + `.btn-primary` | `.btn-ghost` | `.btn-quiet` | `.btn-danger` (or `.danger`
  beside a colour); `.btn-sm` (28px) in rows, toolbars and card heads; `.btn-block`; `.icon-btn`
  (`.icon-btn-sm`); `.link-btn`. One primary button per view.
- Forms: `label.field` (label above, 32px control, `small` = hint), `.form-grid` (3 columns; `.span-2`,
  `.span-all`), `.form-actions`, `fieldset.choices` > `.choice-list` > `label.choice`, `.cell-select`;
  outside a field: `.input`, `.select`, `.textarea`.
- Tables: `.tbl-wrap` > `table.tbl` (36px rows, uppercase heads); `.cell-main`, `.cell-action`,
  `.row-actions`, `.tbl-empty`, `tr.detail`, `.tbl-select` + `tr.selected`, `.tbl-inner`.
- Text: `.muted`, `.subtle`, `.small`, `.error`, `.warn-text`, `.mono`, `.mono-name`, `.num`, `.nowrap`,
  `.truncate`, `.sr-only`; `h4` is the small uppercase label.
- Marks: `.pill.ok|.bad`, `.state.state-<tone>`, `.state-pill`, `.tag`, `.chip`, `.count`, `.pv-tag`,
  `.kind-icon`, `.dot`, `.meter`, `.usage`.
- Blocks: `.card` (`.card-head`, `.card-title`, `.card-actions`, `.card-body`, `.card-foot`,
  `.card-flush`), `.placeholder`, `.banner.banner-<tone>`, `.empty` (`.empty-icon`, `.empty-inline`),
  `.snippet`, `.steps`, `.section`, `.section-head`, `.section-title`, `.toolbar`, `.filters`.
