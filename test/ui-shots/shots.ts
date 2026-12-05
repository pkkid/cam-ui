/**
 * Named shot lists for `pnpm ui:shot --set <name>` (scripts/ui-shot.mjs),
 * so the screenshots a story shows in its PR can be taken again the same
 * way. Each entry takes the same fields as the command line options; `out`
 * is relative to `--out-dir` (default: the current directory). Loaded by
 * Node directly (type stripping), so keep it plain data with erasable types.
 *
 * The default theme is Gruvbox Hard from themes/gruvbox-hard.json, a theme
 * file built from the MIT Gruvbox fixtures in test/fixtures/vscode-themes/gruvbox
 * (LICENSE.txt there), as Mesh UI keeps it.
 */

export type Shot = {
  out: string;
  route?: string;
  theme?: "light" | "dark";
  themeId?: string;
  /** A theme file, or "none" for the app's default theme. */
  themeFile?: string;
  size?: string;
  scale?: number;
  scenario?: string;
  /** CSS selector or `x,y,w,h` to crop to. */
  crop?: string;
  /** Pixels around a selector crop. */
  cropPad?: number;
  before?: string;
  hover?: string;
  wait?: number;
};

/** The topbar alone: the whole window width, cropped to the header. */
const topbar = (theme: "light" | "dark", route: string, name: string): Shot => ({ out: `topbar-${name}-${theme}.png`, route, theme, crop: "header" });

export const SHOTS: Record<string, Shot[]> = {
  /** M1.8: the topbar on each route, light and dark, and the views behind it. */
  shell: [
    topbar("dark", "#/", "wall"),
    topbar("light", "#/", "wall"),
    topbar("dark", "#/events", "events"),
    topbar("light", "#/events", "events"),
    topbar("dark", "#/settings", "settings"),
    topbar("light", "#/settings", "settings"),
    { out: "shell-camera-dark.png", route: "#/camera/front-door", theme: "dark" },
    { out: "shell-events-light.png", route: "#/events", theme: "light" },
  ],
};
