import { useCallback, useEffect, useState } from "react";

/** Light or dark. index.html sets it before the first paint; the user's choice is kept in localStorage. */
export type Theme = "light" | "dark";

const KEY = "catalyx-theme";
const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

function stored(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}

/** The current theme and a toggle. Follows the system until the user picks one. */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => stored() ?? (darkQuery().matches ? "dark" : "light"));

  useEffect(() => apply(theme), [theme]);

  useEffect(() => {
    const q = darkQuery();
    const follow = (e: MediaQueryListEvent) => {
      if (!stored()) setTheme(e.matches ? "dark" : "light");
    };
    q.addEventListener("change", follow);
    return () => q.removeEventListener("change", follow);
  }, []);

  const toggle = useCallback(() => {
    setTheme((t) => {
      const next: Theme = t === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(KEY, next);
      } catch {
        /* private mode: the choice lasts until reload */
      }
      return next;
    });
  }, []);

  return [theme, toggle];
}
