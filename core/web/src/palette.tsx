// The command palette (⌘K / Ctrl K, or the "Go to…" button in the top bar): every screen the person may
// open and a few actions, found by typing. Arrows move, Enter opens, Esc closes; the focus goes back to
// where it was. It only navigates and runs what the sidebar and top bar already offer: no new powers.
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { SearchIcon } from "./icons";
import { matches } from "./ui";

export interface PaletteItem {
  /** Unique, also the test id: `palette-item-<id>`. */
  id: string;
  label: string;
  /** Items of one group are listed together, in the order given. */
  group: string;
  icon?: ReactNode;
  /** A word after the label, such as "Preview". */
  hint?: string;
  /** More words the search finds the item by. */
  keywords?: string;
  run: () => void;
}

/** The key that goes with K: ⌘ on Apple devices, Ctrl elsewhere. */
export const PALETTE_KEY = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl";

/** True for the key press that opens the palette. */
export const isPaletteKey = (e: globalThis.KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k";

export function CommandPalette({ items, onClose }: { items: PaletteItem[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const shown = useMemo(() => items.filter((i) => matches(query, i.label, i.group, i.keywords, i.hint)), [items, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  useEffect(() => {
    document.getElementById(`palette-opt-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (item: PaletteItem) => {
    item.run();
    onClose();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, shown.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (shown[active]) choose(shown[active]);
    } else if (e.key === "Escape" || e.key === "Tab") {
      // The palette is one field and a list: Tab would leave it for the page behind, so it closes instead.
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div
      className="palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="Go to a screen or run an action" data-testid="palette">
        <div className="palette-search">
          <SearchIcon width={16} height={16} />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-autocomplete="list"
            aria-activedescendant={shown[active] ? `palette-opt-${active}` : undefined}
            placeholder="Go to a screen or run an action…"
            spellCheck={false}
            data-testid="palette-input"
          />
          <kbd>Esc</kbd>
        </div>
        <ul id="palette-list" className="palette-list" role="listbox" aria-label="Screens and actions">
          {shown.map((item, i) => (
            <Fragment key={item.id}>
              {(i === 0 || shown[i - 1].group !== item.group) && (
                <li className="palette-group" role="presentation">
                  {item.group}
                </li>
              )}
              <li
                id={`palette-opt-${i}`}
                role="option"
                aria-selected={i === active}
                className={`palette-item${i === active ? " active" : ""}`}
                onMouseMove={() => setActive(i)}
                onClick={() => choose(item)}
                data-testid={`palette-item-${item.id}`}
              >
                <span className="palette-icon">{item.icon}</span>
                <span className="palette-label">{item.label}</span>
                {item.hint && <span className="palette-hint">{item.hint}</span>}
              </li>
            </Fragment>
          ))}
          {shown.length === 0 && (
            <li className="palette-empty" role="presentation">
              Nothing matches “{query}”.
            </li>
          )}
        </ul>
        <div className="palette-foot" aria-hidden="true">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>Enter</kbd> to open
          </span>
          <span>
            <kbd>Esc</kbd> to close
          </span>
        </div>
      </div>
    </div>
  );
}
