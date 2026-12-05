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

/** Sets the wall's view state, then reloads (after the shot's script returns) so the wall reads it and every query starts fresh. */
function wallView(prefs: { group: string | null; layouts: Record<string, string> }): string {
  return `localStorage.setItem("cam-ui:wall:v1", ${JSON.stringify(JSON.stringify(prefs))});
    setTimeout(() => location.reload(), 0);`;
}

/** Sets Settings' Wall options (settings/WallSection.tsx), then reloads so the wall reads them. */
function wallSettings(prefs: Record<string, unknown>): string {
  return `localStorage.setItem("cam-ui:wall-settings:v1", ${JSON.stringify(JSON.stringify(prefs))});
    setTimeout(() => location.reload(), 0);`;
}

/** Two groups for the demo cameras, written as Settings would (app.groups.set, app.cameras.set). */
const WALL_GROUPS = `
  await window.cam.execute("app.groups.set", { groups: ["Outside", "Inside"] });
  for (const name of ["Front door", "Driveway", "Backyard", "Garage"]) await window.cam.execute("app.cameras.set", { camera: name, group: "Outside" });
  for (const name of ["Nursery", "Living room"]) await window.cam.execute("app.cameras.set", { camera: name, group: "Inside" });
`;
/** One Settings section, cropped, in a window tall enough to hold the whole page. */
const settingsSection = (theme: "light" | "dark", section: string): Shot => ({
  out: `settings-${section}-${theme}.png`,
  route: "#/settings",
  theme,
  size: "1280x4400",
  crop: `#settings-${section}`,
  cropPad: 16,
});

const SETTINGS_SECTIONS = ["appearance", "wall", "cameras", "account", "agents", "shortcuts", "about"];

export const SHOTS: Record<string, Shot[]> = {
  /** M1.10: each Settings section, dark and light. */
  settings: SETTINGS_SECTIONS.flatMap((s) => [settingsSection("dark", s), settingsSection("light", s)]),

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
  /** M1.11: the wall, all live (hovering Driveway), one camera in each state, the 1 + 5 layout and a group, light and dark. */
  wall: (["dark", "light"] as const).flatMap((theme): Shot[] => [
    { out: `wall-live-${theme}.png`, theme, scenario: "all_live", hover: `[data-camera="wyze:02DE00000002"]` },
    { out: `wall-states-${theme}.png`, theme, scenario: "states" },
    { out: `wall-1plus5-${theme}.png`, theme, before: wallView({ group: null, layouts: { "": "1+5" } }), wait: 2000 },
    { out: `wall-group-${theme}.png`, theme, before: WALL_GROUPS + wallView({ group: "Outside", layouts: {} }), wait: 2000 },
  ]),
  /** M2.8: the wall playing live demo video from cam-ui-streamd (hovering Driveway for its badge and tools), 1 x 1 letterboxed, and names hidden from Settings, light and dark. */
  video: (["dark", "light"] as const).flatMap((theme): Shot[] => [
    { out: `wall-video-${theme}.png`, theme, hover: `[data-camera="wyze:02DE00000002"]`, wait: 7000 },
    { out: `wall-video-1x1-${theme}.png`, theme, before: wallView({ group: null, layouts: { "": "1x1" } }), wait: 7000 },
    { out: `wall-video-no-names-${theme}.png`, theme, before: wallSettings({ showNames: false, showBadge: false }), hover: `[data-camera="wyze:02DE00000002"]`, wait: 7000 },
  ]),
  /** M3.9: the wall with no camera account (demo signed_out), light and dark. */
  "no-account": (["dark", "light"] as const).map((theme): Shot => ({ out: `wall-no-account-${theme}.png`, theme, scenario: "signed_out" })),
  /** M1.9: the command palette, opened from the topbar search, with a query typed (06-command-palette). */
  palette: [
    palette("dark", "front", "front"),
    palette("light", "front", "front"),
    palette("dark", "", "empty"),
    palette("dark", ">camera.", "ids"),
    palette("dark", "list cameras", "command"),
    palette("light", "settings", "places"),
    // Enter runs camera.list and shows its result in the preview.
    palette("dark", "list cameras", "run", true),
  ],
};

/** Opens the palette from the topbar search and types `query` into it, as a person would; `enter` then presses Enter. */
function palette(theme: "light" | "dark", query: string, name: string, enter = false): Shot {
  const type = JSON.stringify(query);
  const press = enter
    ? `await new Promise((r) => setTimeout(r, 200));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));`
    : "";
  return {
    out: `palette-${name}-${theme}.png`,
    route: "#/",
    theme,
    before: `document.querySelector('button[aria-label="Search or run a command"]').click();
      await new Promise((r) => setTimeout(r, 300));
      const input = document.querySelector("[data-palette-input]");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${type});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      ${press}`,
  };
}
