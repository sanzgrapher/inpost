/** Light / dark theme. CSS reads `data-theme` on <html> (see theme.css). */

export type ThemePref = "system" | "light" | "dark";

const KEY = "inpost.theme";
const dark = window.matchMedia("(prefers-color-scheme: dark)");

export function loadTheme(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function apply() {
  const pref = loadTheme();
  document.documentElement.dataset.theme =
    pref === "system" ? (dark.matches ? "dark" : "light") : pref;
}

export function saveTheme(pref: ThemePref) {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    /* ignore */
  }
  apply();
}

/** Call once before the first render, so the window never flashes the wrong theme. */
export function initTheme() {
  apply();
  dark.addEventListener("change", apply);
}
