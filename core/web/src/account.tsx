// The user menu, opened from the user card in the sidebar.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronIcon, ExternalIcon, LogOutIcon } from "./icons";
import { Avatar } from "./ui";

/** One entry of the user menu: opens a screen in the app (onClick) or a page in a new tab (href). */
export interface MenuEntry {
  testId: string;
  icon: ReactNode;
  text: string;
  onClick?: () => void;
  href?: string;
  /** The screen it opens is the one on view. */
  active?: boolean;
}

export function UserMenu(props: {
  username: string;
  email?: string;
  roles: string[];
  roleLabel: string;
  environment: string;
  sections: { label: string; entries: MenuEntry[] }[];
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = props.sections.some((s) => s.entries.some((e) => e.active));

  // While open: focus the first item, move with the arrow keys, close on Escape (focus back on the card),
  // on Tab, and on a click outside.
  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    items()[0]?.focus();
    const onPointer = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      const list = items();
      const i = list.indexOf(document.activeElement as HTMLElement);
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        list[(i + 1) % list.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        list[(i - 1 + list.length) % list.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        list[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        list[list.length - 1]?.focus();
      } else if (e.key === "Tab") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="user-menu" ref={root}>
      {open && (
        <div className="menu" id="user-menu" role="menu" aria-label="Account" ref={menu} data-testid="user-menu">
          <div className="menu-profile">
            <Avatar name={props.username} large />
            <div className="min0">
              <div className="menu-name">{props.username}</div>
              <div className="muted small truncate">{props.email ?? "No email"}</div>
              {props.roles.length > 0 && (
                <div className="chips">
                  {props.roles.map((r) => (
                    <span key={r} className="chip">
                      {r}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {props.sections
            .filter((s) => s.entries.length > 0)
            .map((s) => (
              <Fragment key={s.label}>
                <div className="menu-sep" role="separator" />
                <div className="menu-label">{s.label}</div>
                {s.entries.map((e) =>
                  e.href ? (
                    <a
                      key={e.testId}
                      role="menuitem"
                      className="menu-item"
                      href={e.href}
                      target="_blank"
                      rel="noreferrer"
                      data-testid={e.testId}
                      onClick={() => setOpen(false)}
                    >
                      {e.icon}
                      <span>{e.text}</span>
                      <ExternalIcon className="menu-ext" />
                    </a>
                  ) : (
                    <button
                      key={e.testId}
                      type="button"
                      role="menuitem"
                      className={`menu-item${e.active ? " active" : ""}`}
                      aria-current={e.active ? "page" : undefined}
                      data-testid={e.testId}
                      onClick={() => {
                        setOpen(false);
                        e.onClick?.();
                      }}
                    >
                      {e.icon}
                      <span>{e.text}</span>
                    </button>
                  ),
                )}
              </Fragment>
            ))}

          <div className="menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="menu-item menu-danger"
            data-testid="sign-out"
            onClick={() => {
              setOpen(false);
              props.onSignOut();
            }}
          >
            <LogOutIcon />
            <span>Sign out</span>
          </button>
          <div className="menu-foot">
            <span className="dot" />
            {props.environment}
          </div>
        </div>
      )}

      <button
        ref={trigger}
        className={`user-card${current ? " current" : ""}`}
        data-testid="user-menu-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? "user-menu" : undefined}
        aria-label={`Account menu for ${props.username}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar name={props.username} />
        <span className="user-meta">
          <span className="user-name" data-testid="username">
            {props.username}
          </span>
          <span className="user-sub">{props.roleLabel}</span>
        </span>
        <ChevronIcon className="user-chevron" />
      </button>
    </div>
  );
}
