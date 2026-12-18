// Small building blocks shared by the real panels and the preview screens.
import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import type { ApiResult } from "./api";
import { ChevronIcon, CloseIcon, SearchIcon } from "./icons";

/** The top of a screen: a small title, one muted line, and the screen's actions on the right. */
export function PageHead({ title, text, actions }: { title: string; text?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="min0">
        <h1>{title}</h1>
        {text && <p>{text}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

/** A titled part of a screen without a frame: heading, an optional muted line and actions, then the content. */
export function Section(props: { title: string; text?: ReactNode; actions?: ReactNode; testId?: string; children: ReactNode }) {
  return (
    <section className="section" data-testid={props.testId}>
      <div className="section-head">
        <div className="min0">
          <h2 className="section-title">{props.title}</h2>
          {props.text && <p>{props.text}</p>}
        </div>
        {props.actions && <div className="page-actions">{props.actions}</div>}
      </div>
      {props.children}
    </section>
  );
}

/** One row of filters and actions above a table or a list; `end` is pushed to the right. */
export function Toolbar({ children, end }: { children?: ReactNode; end?: ReactNode }) {
  return (
    <div className="toolbar">
      {children}
      {end && <div className="toolbar-end">{end}</div>}
    </div>
  );
}

/** A framed block with a small header. `flush` drops the body's padding (for a table), `footer` adds a quiet last row. */
export function Card(props: {
  title: string;
  icon?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div className={`card${props.flush ? " card-flush" : ""}`} data-testid={props.testId}>
      <div className="card-head">
        <div className="card-title">
          {props.icon && <span className="card-icon">{props.icon}</span>}
          <h3>{props.title}</h3>
        </div>
        {props.actions && <div className="card-actions">{props.actions}</div>}
      </div>
      <div className="card-body">{props.children}</div>
      {props.footer && <div className="card-foot">{props.footer}</div>}
    </div>
  );
}

/** The stat strip: one bordered row of `Stat` cells that wraps on narrow screens. */
export function Stats({ children }: { children: ReactNode }) {
  return <div className="stats">{children}</div>;
}

/** One figure in a stat strip: a small label over a modest value (wrap plain text in `.stat-big`). */
export function Stat(props: { icon?: ReactNode; label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="stat">
      <div className="stat-head">
        {props.icon && <span className="stat-icon">{props.icon}</span>}
        {props.label}
      </div>
      <div className="stat-value">{props.value}</div>
      {props.hint && <div className="muted small">{props.hint}</div>}
    </div>
  );
}

/** Facts as label and value rows with hairlines between them; a row's `testId` goes on its value. */
export function KeyValue({ items }: { items: { label: string; value: ReactNode; testId?: string }[] }) {
  return (
    <dl className="kv">
      {items.map((i) => (
        <Fragment key={i.label}>
          <dt>{i.label}</dt>
          <dd data-testid={i.testId}>{i.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** A segmented control: a few views or filters of one list, one of them on; `count` shows beside a label (`warn`: in the warning colour when not 0). */
export function Segmented<T extends string>(props: {
  label: string;
  value: T;
  options: { value: T; label: ReactNode; count?: number; warn?: boolean; testId?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={o.value === props.value ? "on" : undefined}
          aria-pressed={o.value === props.value}
          data-testid={o.testId}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
          {o.count !== undefined && <span className={o.warn && o.count > 0 ? "count count-warn" : "count"}>{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** A one-line message across a screen, coloured by tone; `action` sits at its right end. */
export function Banner(props: { tone?: Tone; icon?: ReactNode; action?: ReactNode; testId?: string; children: ReactNode }) {
  return (
    <div className={`banner banner-${props.tone ?? "idle"}`} data-testid={props.testId}>
      {props.icon}
      <span className="min0">{props.children}</span>
      {props.action}
    </div>
  );
}

/** What a screen or a list shows when there is nothing: an icon, a short title, one line, and what to do next. */
export function EmptyState(props: {
  title: string;
  icon?: ReactNode;
  actions?: ReactNode;
  inline?: boolean;
  testId?: string;
  children?: ReactNode;
}) {
  return (
    <section className={`empty${props.inline ? " empty-inline" : ""}`} data-testid={props.testId}>
      {props.icon && <div className="empty-icon">{props.icon}</div>}
      <h2>{props.title}</h2>
      {props.children && <p className="muted">{props.children}</p>}
      {props.actions && <div className="page-actions">{props.actions}</div>}
    </section>
  );
}

/**
 * A form that opens on demand above its list and closes again: a framed panel with a title, an optional
 * line of text and a close button; Escape closes it. `id` is what the opening button's aria-controls names.
 */
export function FormPanel(props: { title: string; text?: ReactNode; onClose: () => void; children: ReactNode; id?: string; testId?: string; closeLabel?: string }) {
  return (
    <section
      className="form-panel"
      id={props.id}
      aria-label={props.title}
      data-testid={props.testId}
      onKeyDown={(e) => {
        if (e.key === "Escape") props.onClose();
      }}
    >
      <div className="form-panel-head">
        <div className="min0">
          <h3>{props.title}</h3>
          {props.text && <p>{props.text}</p>}
        </div>
        <button type="button" className="icon-btn icon-btn-sm" aria-label={props.closeLabel ?? `Close: ${props.title}`} onClick={props.onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="form-panel-body">{props.children}</div>
    </section>
  );
}

// ------------------------------------------------------------------ lists
// One way to find a row in a long list, on every screen: useList holds the search text, the filter, the
// sort and how many rows are on screen; ListBar, SortTh, ListFoot and NoMatches render them. Each control
// appears only when the list is long enough to need it (LIST), so a short list stays a plain table.

/** From how many rows a list gets its filters and its search box, how many rows show at first, and how
 *  few hidden rows are not worth a "Show more" (they are shown instead). */
export const LIST = { filters: 6, search: 10, page: 25, slack: 10 } as const;

/** True when every word typed is in one of the texts. */
export function matches(query: string, ...texts: (string | null | undefined)[]): boolean {
  const hay = texts.filter(Boolean).join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

/** Comparators for a list's `order` and `sorts`, ascending; a row without the value comes last. */
export const by = {
  text:
    <T,>(f: (row: T) => string | null | undefined) =>
    (a: T, b: T) => {
      const [x, y] = [f(a), f(b)];
      return x == null || y == null ? Number(x == null) - Number(y == null) : x.localeCompare(y, undefined, { numeric: true, sensitivity: "base" });
    },
  num:
    <T,>(f: (row: T) => number | null | undefined) =>
    (a: T, b: T) => {
      const [x, y] = [f(a), f(b)];
      return x == null || y == null ? Number(x == null) - Number(y == null) : x - y;
    },
  /** ISO dates, oldest first. */
  date:
    <T,>(f: (row: T) => string | null | undefined) =>
    (a: T, b: T) => {
      const [x, y] = [f(a), f(b)];
      return !x || !y ? Number(!x) - Number(!y) : x < y ? -1 : x > y ? 1 : 0;
    },
  /** The first comparator that tells the two rows apart. */
  all:
    <T,>(...list: ((a: T, b: T) => number)[]) =>
    (a: T, b: T) => {
      for (const c of list) {
        const n = c(a, b);
        if (n !== 0) return n;
      }
      return 0;
    },
  desc:
    <T,>(c: (a: T, b: T) => number) =>
    (a: T, b: T) =>
      c(b, a),
};

/** One filter of a list. The first of a list's filters is its widest ("All"): clearing goes back to it. */
export interface ListFilter<T, F extends string = string> {
  value: F;
  label: string;
  test: (row: T) => boolean;
  /** Its count shows in the warning colour: rows that need a look. */
  warn?: boolean;
  /** Left out while no row matches it. */
  hideEmpty?: boolean;
  testId?: string;
}

export interface ListOptions<T, F extends string, S extends string> {
  /** What tells one row from another (kept rows are named by it). */
  key: (row: T) => string;
  /** The texts the search box looks in. Without it the list has no search. */
  text?: (row: T) => (string | null | undefined)[];
  filters?: ListFilter<T, F>[];
  /** The filter that is on at first; the first one otherwise. */
  initial?: F;
  /** The order before a column head is clicked: what needs attention first. Without it, as given. */
  order?: (a: T, b: T) => number;
  /** A comparator per sortable column, ascending. */
  sorts?: Partial<Record<S, (a: T, b: T) => number>>;
  /** Rows on screen at first and added by "Show more" (LIST.page); 0 shows every row. */
  page?: number;
}

export interface ListState<T, F extends string = string, S extends string = string> {
  /** The rows on screen. */
  rows: T[];
  /** Every row, the rows that pass search and filter, and how many of those are on screen. */
  total: number;
  matched: number;
  query: string;
  setQuery: (q: string) => void;
  /** Long enough for a search box / for the filters. */
  searchable: boolean;
  filterable: boolean;
  filter: F | null;
  setFilter: (f: F) => void;
  filters: { value: F; label: string; count: number; warn?: boolean; testId?: string }[];
  sort: { by: S; dir: "asc" | "desc" } | null;
  /** A click on a column head: ascending, descending, then back to the list's own order. */
  sortBy: (by: S) => void;
  sortable: (by: S) => boolean;
  more: () => void;
  all: () => void;
  /** Search or a filter hides rows. */
  narrowed: boolean;
  clear: () => void;
  /** Keeps a row on screen whatever the filter says: the one just made or acted on. */
  keep: (key: string) => void;
  /** Back to the first view (after something new was made, so it is on top and seen). */
  reset: () => void;
}

/** The state of one list: search, filter, sort and paging over rows the API gave whole. */
export function useList<T, F extends string = never, S extends string = never>(all: T[] | null | undefined, o: ListOptions<T, F, S>): ListState<T, F, S> {
  const page = o.page ?? LIST.page;
  const [query, setQueryRaw] = useState("");
  const [picked, setPicked] = useState<F | null>(null);
  const [sort, setSort] = useState<{ by: S; dir: "asc" | "desc" } | null>(null);
  const [limit, setLimit] = useState(page);
  const [kept, setKept] = useState<Set<string>>(() => new Set());
  const opts = useRef(o);
  opts.current = o;

  const list = all ?? [];
  const total = list.length;
  const defs = o.filters ?? [];
  const filterable = defs.length > 1 && total >= LIST.filters;
  const searchable = !!o.text && total >= LIST.search;
  const filter = filterable ? (picked ?? o.initial ?? defs[0].value) : null;
  const q = searchable ? query.trim() : "";

  const { rows, matched } = useMemo(() => {
    const { key, text, filters, order, sorts } = opts.current;
    const test = filter === null ? null : (filters?.find((f) => f.value === filter)?.test ?? null);
    let out = list.filter((row) => (!q || !text || matches(q, ...text(row))) && (!test || test(row) || kept.has(key(row))));
    const by = sort ? sorts?.[sort.by] : undefined;
    if (by) out = [...out].sort((a, b) => (sort?.dir === "desc" ? by(b, a) : by(a, b)));
    else if (order) out = [...out].sort(order);
    const matched = out.length;
    const cut = page > 0 && matched > limit + LIST.slack;
    return { rows: cut ? out.filter((row, i) => i < limit || kept.has(key(row))) : out, matched };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, q, filter, sort, limit, kept, page]);

  const first = () => {
    setLimit(page);
    setKept((k) => (k.size ? new Set() : k));
  };
  return {
    rows,
    total,
    matched,
    query,
    setQuery: (v) => {
      setQueryRaw(v);
      first();
    },
    searchable,
    filterable,
    filter,
    setFilter: (f) => {
      setPicked(f);
      first();
    },
    filters: filterable
      ? defs.map((f) => ({ value: f.value, label: f.label, count: list.filter(f.test).length, warn: f.warn, testId: f.testId, hideEmpty: f.hideEmpty })).filter((f) => !f.hideEmpty || f.count > 0 || f.value === filter)
      : [],
    sort,
    sortBy: (by) => {
      setSort((s) => (s?.by !== by ? { by, dir: "asc" } : s.dir === "asc" ? { by, dir: "desc" } : null));
      setLimit(page);
    },
    sortable: (by) => !!o.sorts?.[by] && total > 1,
    more: () => setLimit((l) => l + page),
    all: () => setLimit(Number.MAX_SAFE_INTEGER),
    narrowed: q !== "" || (filter !== null && filter !== defs[0].value),
    clear: () => {
      setQueryRaw("");
      setPicked(defs[0]?.value ?? null);
      first();
    },
    keep: (key) => setKept((k) => (k.has(key) ? k : new Set(k).add(key))),
    reset: () => {
      setQueryRaw("");
      setPicked(null);
      setSort(null);
      first();
    },
  };
}

/** The search box of a list: type to narrow, the cross (or Escape) empties it, "/" anywhere on the page puts the cursor in it. */
export function SearchBox(props: { value: string; onChange: (v: string) => void; label: string; testId?: string }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const at = e.target as HTMLElement | null;
      if (at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName))) return;
      // The first search box that is on screen takes it.
      if (!input.current || input.current.getClientRects().length === 0) return;
      e.preventDefault();
      input.current.focus();
      input.current.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="search">
      <SearchIcon className="search-icon" width={14} height={14} />
      <input
        ref={input}
        type="search"
        className="input"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && props.value) {
            e.stopPropagation();
            props.onChange("");
          }
        }}
        placeholder={props.label}
        aria-label={props.label}
        aria-keyshortcuts="/"
        data-testid={props.testId}
      />
      {props.value ? (
        <button type="button" className="search-clear" aria-label="Clear the search" onClick={() => (props.onChange(""), input.current?.focus())}>
          <CloseIcon />
        </button>
      ) : (
        <kbd aria-hidden="true">/</kbd>
      )}
    </div>
  );
}

/**
 * The row above a list: `children` (a title, a count) on the left, then the search box and the filters when
 * the list is long enough for them, and `end` (the list's actions) on the right. `search` is the box's label.
 */
export function ListBar<T, F extends string, S extends string>(props: {
  list: ListState<T, F, S>;
  search?: string;
  searchTestId?: string;
  filterLabel?: string;
  children?: ReactNode;
  end?: ReactNode;
}) {
  const { list } = props;
  const search = list.searchable && props.search;
  if (!search && !list.filterable && !props.children && !props.end) return null;
  return (
    <div className="toolbar list-bar">
      {props.children}
      {search && <SearchBox value={list.query} onChange={list.setQuery} label={search} testId={props.searchTestId} />}
      {list.filterable && <Segmented<F> label={props.filterLabel ?? "Show"} value={list.filter as F} onChange={list.setFilter} options={list.filters} />}
      {props.end && <div className="toolbar-end">{props.end}</div>}
    </div>
  );
}

/** A column head that sorts its list: a click sorts ascending, the next descending, the third puts the list's own order back. */
export function SortTh<T, F extends string, S extends string>(props: { list: ListState<T, F, S>; by: S; children: ReactNode; className?: string }) {
  const { list, by } = props;
  if (!list.sortable(by)) return <th className={props.className}>{props.children}</th>;
  const dir = list.sort?.by === by ? list.sort.dir : null;
  return (
    <th className={props.className} aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}>
      <button type="button" className={`th-sort${dir ? ` th-sort-${dir}` : ""}`} onClick={() => list.sortBy(by)}>
        {props.children}
        <i aria-hidden="true" />
      </button>
    </th>
  );
}

/** Under a list: which rows are on screen ("1–25 of 60") with "Show more", or how many match with "Clear". Nothing when all is shown. */
export function ListFoot<T, F extends string, S extends string>(props: { list: ListState<T, F, S>; noun: string; children?: ReactNode }) {
  const { list } = props;
  const hidden = list.matched - list.rows.length;
  if (hidden <= 0 && !(list.narrowed && list.matched > 0) && !props.children) return null;
  const next = Math.min(hidden, LIST.page);
  return (
    <div className="list-foot" data-testid="list-foot">
      <span className="list-range" role="status">
        {hidden > 0 ? (
          <>
            <b>1–{list.rows.length}</b> of {list.matched}
            {list.narrowed ? ` matching, ${list.total} in all` : ` ${props.noun}`}
          </>
        ) : list.narrowed ? (
          <>
            <b>{list.matched}</b> of {list.total} {props.noun}
          </>
        ) : null}
      </span>
      {hidden > 0 && (
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={list.more} data-testid="list-more">
            Show {next} more
          </button>
          {hidden > next && (
            <button type="button" className="btn btn-quiet btn-sm" onClick={list.all} data-testid="list-all">
              Show all
            </button>
          )}
        </>
      )}
      {hidden <= 0 && list.narrowed && (
        <button type="button" className="link-btn" onClick={list.clear}>
          Show all {list.total}
        </button>
      )}
      {props.children}
    </div>
  );
}

/** What a list says when search and filters leave no row, with the way back. `colSpan`: as a table row. */
export function NoMatches<T, F extends string, S extends string>(props: { list: ListState<T, F, S>; noun: string; colSpan?: number }) {
  const { list } = props;
  if (list.total === 0 || list.matched > 0) return null;
  const q = list.query.trim();
  const body = (
    <div className="no-matches" data-testid="no-matches">
      <span>{q ? `No ${props.noun} match “${q}”${list.filter !== null && list.filter !== list.filters[0]?.value ? " in this filter" : ""}.` : `No ${props.noun} in this filter.`}</span>
      <button type="button" className="link-btn" onClick={list.clear}>
        Show all {list.total}
      </button>
    </div>
  );
  return props.colSpan ? (
    <tr>
      <td colSpan={props.colSpan} className="tbl-empty">
        {body}
      </td>
    </tr>
  ) : (
    body
  );
}

/**
 * One of many, picked from a menu: the button shows the choice, the menu lists them all in groups, with a
 * search box when there are many. For what a segmented control holds until it would wrap (a person's
 * workspaces). Escape and a click elsewhere close it; the arrow keys walk the choices.
 */
export function Picker<V extends string>(props: {
  label: string;
  value: V;
  options: { value: V; label: string; hint?: string; group?: string; mark?: ReactNode; testId?: string }[];
  onChange: (value: V) => void;
  icon?: ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const current = props.options.find((o) => o.value === props.value);
  const searchable = props.options.length >= LIST.search;
  const shown = props.options.filter((o) => matches(query, o.label, o.hint, o.group));

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setQuery("");
    const first = root.current?.querySelector<HTMLElement>(searchable ? "input" : '[aria-pressed="true"]');
    first?.focus();
  }, [open, searchable]);

  const step = (by: number) => {
    const items = Array.from(root.current?.querySelectorAll<HTMLElement>(".picker-item") ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[Math.max(0, Math.min(items.length - 1, at + by))]?.focus();
  };
  let group: string | undefined;

  return (
    <div
      className="picker"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          root.current?.querySelector<HTMLElement>(".picker-button")?.focus();
        } else if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
          e.preventDefault();
          step(e.key === "ArrowDown" ? 1 : -1);
        }
      }}
    >
      <button type="button" className="picker-button" aria-haspopup="true" aria-expanded={open} aria-label={`${props.label}: ${current?.label ?? ""}`} data-testid={props.testId} onClick={() => setOpen(!open)}>
        {props.icon && <span className="picker-icon">{props.icon}</span>}
        <span className="picker-label">{props.label}</span>
        <b className="truncate">{current?.label ?? "Choose…"}</b>
        {current?.hint && <span className="count">{current.hint}</span>}
        <ChevronIcon className="picker-chevron" />
      </button>
      {open && (
        <div className="picker-menu" role="group" aria-label={props.label}>
          {searchable && (
            <div className="picker-search">
              <input type="search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Find among ${props.options.length}`} aria-label={`Find: ${props.label}`} />
            </div>
          )}
          <div className="picker-list">
            {shown.length === 0 && <p className="picker-none">Nothing matches.</p>}
            {shown.map((o) => {
              const head = o.group !== group ? (group = o.group) : undefined;
              return (
                <Fragment key={o.value}>
                  {head && <div className="menu-label">{head}</div>}
                  <button
                    type="button"
                    className={`picker-item${o.value === props.value ? " on" : ""}`}
                    aria-pressed={o.value === props.value}
                    data-testid={o.testId}
                    onClick={() => {
                      props.onChange(o.value);
                      setOpen(false);
                    }}
                  >
                    <span className="truncate">{o.label}</span>
                    {o.mark}
                    {o.hint && <span className="count">{o.hint}</span>}
                  </button>
                </Fragment>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** A few of many small things in a cell (apps, limits): the first `max`, then "+N" that names the rest on hover. */
export function Overflow({ items, max = 2 }: { items: { key: string; node: ReactNode; text: string }[]; max?: number }) {
  const cut = items.length > max ? max : items.length;
  const rest = items.slice(cut);
  return (
    <div className="tag-list tag-list-one">
      {items.slice(0, cut).map((i) => (
        <Fragment key={i.key}>{i.node}</Fragment>
      ))}
      {rest.length > 0 && (
        <span className="tag tag-more" title={rest.map((i) => i.text).join(", ")}>
          +{rest.length}
        </span>
      )}
    </div>
  );
}

/** A date as a person reads a deadline: "today", "in 5 days", "3 days ago"; null when it is further than `within` days away. */
export function daysAway(iso: string | null | undefined, within = 14): { days: number; text: string } | null {
  if (!iso) return null;
  const days = Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
  if (Number.isNaN(days) || Math.abs(days) > within) return null;
  return { days, text: days === 0 ? "today" : days === 1 ? "tomorrow" : days > 0 ? `in ${days} days` : days === -1 ? "yesterday" : `${-days} days ago` };
}

export function Avatar({ name, large }: { name: string; large?: boolean }) {
  const initials = name.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
  return <span className={`avatar${large ? " avatar-lg" : ""}`}>{initials}</span>;
}

/** A shimmering bar where a value is still loading. */
export function Skeleton({ width }: { width?: number }) {
  return <span className="skeleton" style={width ? { width } : undefined} />;
}

/** Health as a pill: "ok" reads Healthy, anything else is shown as it is. */
export function Status({ value }: { value: string }) {
  const ok = value === "ok";
  return (
    <span className={ok ? "pill ok" : "pill bad"}>
      <span className="dot" />
      {ok ? "Healthy" : value}
    </span>
  );
}

/** An API answer: its HTTP status, the time it took and the body (`collapsed`: behind "Raw response"). */
export function ResultView({ result, testId, collapsed }: { result: ApiResult; testId: string; collapsed?: boolean }) {
  const ok = result.status >= 200 && result.status < 300;
  const json = typeof result.body === "string" ? result.body : JSON.stringify(result.body, null, 2);
  return (
    <div className="result" data-testid={testId}>
      <div className="result-head">
        <span className={ok ? "pill ok" : "pill bad"} data-testid={`${testId}-status`}>
          HTTP {result.status}
        </span>
        <span className="muted small">{result.ms} ms</span>
      </div>
      {collapsed ? (
        <details>
          <summary>Raw response</summary>
          <pre>{json}</pre>
        </details>
      ) : (
        <pre>{json}</pre>
      )}
    </div>
  );
}

/**
 * A row that opens like its own toggle: a click anywhere on it presses the row's `[data-row-toggle]` button.
 * Clicks on a control in the row (a button, link, field, choice) and selecting text are left alone; the
 * button stays the keyboard's way in. Give the row the class `row-click` and this as its onClick.
 */
export function rowToggle(e: ReactMouseEvent<HTMLElement>) {
  const target = e.target as HTMLElement;
  if (target.closest("button, a, input, select, textarea, label, summary, [role=button], [contenteditable]")) return;
  if (window.getSelection()?.toString()) return;
  e.currentTarget.querySelector<HTMLElement>("[data-row-toggle]")?.click();
}

export function Centered({ children }: { children: ReactNode }) {
  return <div className="centered">{children}</div>;
}

// ------------------------------------------------------------------ preview helpers

/** Health or progress of something: the tone of a StateDot, StatePill or Banner. */
export type Tone = "ok" | "busy" | "idle" | "bad";

/** A coloured dot with a label, for a state in a table row or a list. */
export function StateDot({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`state state-${tone}`}>
      <i />
      {children}
    </span>
  );
}

/** A state as a small coloured pill, where it has to stand out more than a dot. */
export function StatePill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`state-pill state-${tone}`}>{children}</span>;
}

/** A small neutral label (a kind, a version, a role). */
export function Tag({ children }: { children: ReactNode }) {
  return <span className="tag">{children}</span>;
}

/** A thin bar for a percentage; `warn` marks it as near a limit. */
export function Meter({ value, warn }: { value: number; warn?: boolean }) {
  return (
    <span className={`meter${warn ? " warn" : ""}`} role="img" aria-label={`${value}%`}>
      <i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </span>
  );
}

/**
 * Says, in one slim line, that a screen is a preview with sample data. Every preview screen shows it, so
 * nobody mistakes the sample rows for real deployments.
 */
export function PreviewNote({ children }: { children?: ReactNode }) {
  return (
    <div className="preview-note" data-testid="preview-note">
      <span className="pv-tag">Preview</span>
      <span>{children ?? "Sample data. This screen is not connected yet, so its actions change nothing."}</span>
    </div>
  );
}

const PREVIEW_EVENT = "catalyx-preview-action";

/**
 * A button on a preview screen. It looks and responds like a real button, so the flow can be tried, but it
 * changes nothing: a click only shows a note (PreviewToast) that the screen is not connected yet.
 */
export function PreviewButton({
  children,
  primary,
  danger,
  testid,
  guard,
}: {
  children: ReactNode;
  primary?: boolean;
  danger?: boolean;
  testid?: string;
  /** Checks the form first (e.g. a required reason); false stops the action. */
  guard?: () => boolean;
}) {
  return (
    <button
      type="button"
      className={`btn ${primary ? "btn-primary" : danger ? "btn-danger" : "btn-ghost"} btn-sm`}
      data-preview-action=""
      data-testid={testid}
      title="Preview: available once this screen is connected"
      onClick={(e) => {
        if (guard && !guard()) return;
        window.dispatchEvent(new CustomEvent(PREVIEW_EVENT, { detail: e.currentTarget.textContent?.trim() ?? "" }));
      }}
    >
      {children}
    </button>
  );
}

/** Shows, for a few seconds, that a preview action was not carried out. Mounted once by the app shell. */
export function PreviewToast() {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const show = (e: Event) => {
      setLabel((e as CustomEvent<string>).detail || "This action");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setLabel(null), 2800);
    };
    window.addEventListener(PREVIEW_EVENT, show);
    return () => {
      window.removeEventListener(PREVIEW_EVENT, show);
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <div className="toast-region" role="status" aria-live="polite">
      {label && (
        <div className="toast" data-testid="preview-toast">
          <span className="pv-tag">Preview</span>
          <span>
            <b>{label}</b> is not connected yet, so nothing changed.
          </span>
        </div>
      )}
    </div>
  );
}
