/**
 * Applies a theme palette to the document as --theme-* custom properties and
 * keeps the native titlebar overlay in sync. Preferences live in localStorage.
 *
 * As in T3 Code, light and dark are picked separately: `light` is the theme
 * used in light mode and `dark` the one used in dark mode, so a pair can mix
 * two themes or two styles of one collection (Gruvbox Soft by day, Hard at
 * night). Picking a theme by its name sets both.
 */
import { useSyncExternalStore } from "react";

import {
  DEFAULT_THEME,
  findTheme,
  parseThemeSettings,
  subscribeThemeLibrary,
  type AppearanceMode,
  type ThemeSettings,
} from "./themeLibrary";
import {
  SERIES_HUES,
  THEME_COLOR_ROLES,
  getSeriesForAppearance,
  getThemeColorsForAppearance,
  getThemeModes,
  themeVariable,
  type SeriesPalette,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
} from "./themePalettes";

export type { AppearanceMode, ThemeSettings };

const STORAGE_KEY = "cam-ui:theme:v1";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function readSettings(): ThemeSettings {
  try {
    return parseThemeSettings(localStorage.getItem(STORAGE_KEY), (id) => findTheme(id) !== undefined);
  } catch {
    return parseThemeSettings(null, () => false);
  }
}

let settings = readSettings();

export function resolveAppearance(mode: AppearanceMode): ThemeAppearance {
  if (mode !== "system") return mode;
  return systemDark.matches ? "dark" : "light";
}

/** The theme picked for an appearance. */
export function themeFor(current: ThemeSettings, appearance: ThemeAppearance): ThemeDefinition {
  return findTheme(current[appearance]) ?? DEFAULT_THEME;
}


/** Colors the theme editor is showing in place of the picked theme, while it is open. */
export type ThemePreview = { colors: ThemeColors; series: SeriesPalette; appearance: ThemeAppearance };
let preview: ThemePreview | null = null;

/**
 * Paints the theme editor's draft over the whole window (null puts the
 * picked theme back). The preview wins over settings changes until cleared.
 */
export function setThemePreview(next: ThemePreview | null): void {
  preview = next;
  applyTheme();
}

export function applyTheme(): void {
  if (preview) return paint(preview.colors, preview.series, preview.appearance, "preview");
  const wanted = resolveAppearance(settings.mode);
  const theme = themeFor(settings, wanted);
  // A one-appearance theme shows as itself, so the page stays legible.
  const appearance = getThemeModes(theme).includes(wanted) ? wanted : theme.appearance;
  paint(getThemeColorsForAppearance(theme, appearance), getSeriesForAppearance(theme, appearance), appearance, theme.id);
}

function paint(colors: ThemeColors, series: SeriesPalette, appearance: ThemeAppearance, id: string): void {
  const root = document.documentElement;

  root.classList.add("no-transitions");
  root.classList.toggle("dark", appearance === "dark");
  root.dataset.themeId = id;
  for (const role of THEME_COLOR_ROLES) {
    root.style.setProperty(themeVariable(role), colors[role]);
  }
  for (const hue of SERIES_HUES) {
    root.style.setProperty(`--series-${hue}`, series[hue]);
  }
  // Force a style flush before re-enabling transitions.
  void root.offsetHeight;
  root.classList.remove("no-transitions");

  titlebarBridge()?.setTitlebarColors?.({
    color: toHex(colors.chrome),
    symbolColor: toHex(colors.toolbarForeground),
  });
}

type TitlebarColors = { color: string; symbolColor: string };

/**
 * The host's titlebar overlay call on `window.cam`, when the bridge has it
 * (M1.3 adds it with the custom titlebar). Read loosely so this module does
 * not depend on the full bridge type.
 */
function titlebarBridge(): { setTitlebarColors?: (colors: TitlebarColors) => void } | undefined {
  return (window as unknown as { cam?: { setTitlebarColors?: (colors: TitlebarColors) => void } }).cam;
}

/** Electron's titlebar overlay only understands hex/rgb, so resolve any CSS color. */
function toHex(color: string): string {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return "#000000";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** The topbar toggle: flip between the light and dark pick. */
export function toggleAppearance(): void {
  setThemeSettings({ mode: resolveAppearance(settings.mode) === "dark" ? "light" : "dark" });
}

export function setThemeSettings(next: Partial<ThemeSettings>): void {
  settings = { ...settings, ...next };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage unavailable: keep the change for this session only.
  }
  applyTheme();
  listeners.forEach((l) => l());
}

/**
 * Uses themes for every appearance they cover: each mode takes the first
 * theme that has it (a pair sets both; Catppuccin's one light and three
 * dark themes set Latte and Mocha). Modes none of them have stay as they are.
 */
export function pickThemeEverywhere(...themes: ReadonlyArray<ThemeDefinition>): void {
  const next: Partial<ThemeSettings> = {};
  for (const theme of themes) {
    for (const mode of getThemeModes(theme)) next[mode] ??= theme.id;
  }
  setThemeSettings(next);
}

systemDark.addEventListener("change", () => {
  if (settings.mode === "system") applyTheme();
  listeners.forEach((l) => l());
});

// A removed theme falls back to the default.
subscribeThemeLibrary(() => {
  const exists = (id: string) => findTheme(id) !== undefined;
  if (!exists(settings.light) || !exists(settings.dark)) {
    setThemeSettings({
      light: exists(settings.light) ? settings.light : DEFAULT_THEME.id,
      dark: exists(settings.dark) ? settings.dark : DEFAULT_THEME.id,
    });
  }
});

export function useThemeSettings(): ThemeSettings {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => settings,
  );
}

/** The appearance in effect now, following the system when the mode is "system". */
export function useResolvedAppearance(): ThemeAppearance {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => resolveAppearance(settings.mode),
  );
}
