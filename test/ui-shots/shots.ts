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

import { readFileSync } from "node:fs";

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

/** One #/dev/ui gallery section, cropped, in a window tall enough to hold the whole gallery. */
const galleryShot = (theme: "light" | "dark", section: string): Shot => ({
  out: `gallery-${section}-${theme}.png`,
  route: "#/dev/ui",
  theme,
  size: "1280x4400",
  crop: `#gallery-${section}`,
  cropPad: 16,
  wait: 500,
});

/** Sets a React-controlled input's value as typing would. */
const TYPE_INTO = `
  const typeInto = (sel, v) => {
    const el = document.querySelector(sel);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const dialog = () => document.querySelector('[data-slot="signin-dialog"]');
  const press = async (label) => {
    [...dialog().querySelectorAll("button")].find((b) => b.textContent.trim() === label).click();
    await pause(400);
  };
`;

/** Opens Camera accounts' Sign in… and walks the demo sign-in to `step` (signin/SignInDialog.tsx); `code` signs in as +code, so the demo asks for 123456. */
function signInTo(step: "account" | "key" | "code" | "cameras" | "rate", code = false): string {
  const email = code ? "alex+code@example.com" : "alex@example.com";
  let js = `${TYPE_INTO}
    document.querySelector('#settings-account [data-brand] button').click();
    await pause(400);
    typeInto('[data-slot="signin-dialog"] input[name="email"]', ${JSON.stringify(email)});
    typeInto('[data-slot="signin-dialog"] input[name="password"]', "correct-horse");
    await pause(100);`;
  if (step === "account") return js;
  js += `
    await press("Continue");
    typeInto('[data-slot="signin-dialog"] input[name="keyId"]', "0c7d3b52-9e41-4f8a-b6d2-1a8e55c03f9a");
    typeInto('[data-slot="signin-dialog"] input[name="apiKey"]', "invented-demo-key");
    await pause(100);`;
  if (step === "key") return js;
  js += `
    await press("Sign in");
    await pause(600);`;
  if (step === "code") {
    // Three of the six digits typed.
    return `${js}
    for (const [i, d] of ["3", "0", "8"].entries()) typeInto('[data-slot="signin-dialog"] input[aria-label="Digit ' + (i + 1) + '"]', d);
    await pause(200);`;
  }
  if (code) js += `
    for (const [i, d] of [..."123456"].entries()) typeInto('[data-slot="signin-dialog"] input[aria-label="Digit ' + (i + 1) + '"]', d);
    await pause(1200);`;
  return js;
}

/** The sign-in dialog at one step, cropped to the dialog, from the demo's signed_out scenario. */
const signInShot = (theme: "light" | "dark", name: string, before: string): Shot => ({
  out: `signin-${name}-${theme}.png`,
  route: "#/settings/account",
  theme,
  scenario: "signed_out",
  before,
  crop: '[data-slot="signin-dialog"]',
  cropPad: 24,
  wait: 800,
});

const SETTINGS_SECTIONS = ["appearance", "wall", "cameras", "account", "agents", "shortcuts", "about"];

export const SHOTS: Record<string, Shot[]> = {
  "camera-pan": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const shared = { theme, route: "#/camera/wyze%3A02DE00000004", wait: 2600, crop: '[data-slot="camera-panel"]', cropPad: 6 };
    return [
      { ...shared, out: `pan-wide-${theme}.png`, size: "1280x1160", before: readFileSync(new URL("./pan.js", import.meta.url), "utf8") },
      { ...shared, out: `pan-narrow-${theme}.png`, size: "650x1050", before: `document.querySelector('[data-category="pan"]').click();` },
    ];
  }),
  "camera-zone": (["dark", "light"] as const).flatMap(zoneShots),
  "camera-detection": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const route = "#/camera/wyze%3A02DE00000002";
    const before = readFileSync(new URL("./detection.js", import.meta.url), "utf8");
    const crop = '[data-slot="camera-panel"]';
    return [
      { out: `detection-wide-${theme}.png`, route, theme, size: "1360x710", before, crop },
      { out: `detection-narrow-${theme}.png`, route, theme, size: "740x710", before, crop },
    ];
  }),
  /** M1.10: each Settings section, dark and light. */
  settings: SETTINGS_SECTIONS.flatMap((s) => [settingsSection("dark", s), settingsSection("light", s)]),

  /** M3.8: Camera accounts signed in and out, and each sign-in dialog step, dark and light. */
  signin: (["dark", "light"] as const).flatMap((theme): Shot[] => [
    settingsSection(theme, "account"),
    { ...settingsSection(theme, "account"), out: `settings-account-signed-out-${theme}.png`, scenario: "signed_out" },
    signInShot(theme, "1-account", signInTo("account")),
    signInShot(theme, "2-key", signInTo("key")),
    signInShot(theme, "3-code", signInTo("code", true)),
    signInShot(theme, "4-cameras", signInTo("cameras", true)),
    {
      ...settingsSection(theme, "account"),
      out: `settings-account-sign-out-confirm-${theme}.png`,
      before: `document.querySelector('#settings-account [data-brand] button').click();`,
      crop: '[data-slot="dialog-popup"]',
      cropPad: 24,
    },
  ]),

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
  /**
   * M5.4: the gallery's hero (hovering the header chart for its tooltip), bar chart and filter bar (with the
   * Type dropdown open), light and dark. #/dev/ui exists only when import.meta.env.DEV is true, so build out/ with it
   * first, then shoot without rebuilding (and rebuild out/ normally after):
   * `node --input-type=module -e 'await (await import("electron-vite")).build({ root: ".", define: { "import.meta.env.DEV": "true" } })'`
   * then `pnpm ui:shot --no-build --set gallery`.
   */
  gallery: (["dark", "light"] as const).flatMap((theme): Shot[] => [
    { ...galleryShot(theme, "hero"), hover: '#gallery-hero [role="img"]' },
    galleryShot(theme, "charts"),
    {
      ...galleryShot(theme, "filter-bar"),
      before: `document.querySelector('#gallery-filter-bar button[aria-label="Type"]').click();`,
      crop: "#gallery-filter-bar",
      cropPad: 160,
    },
  ]),
  /** M4.5: the Camera view on demo (Nursery playing, its switcher open, Living room off, Shed not supported), and at 1000px with the panel under the video, light and dark. */
  camera: (["dark", "light"] as const).flatMap((theme): Shot[] => [
    { out: `camera-${theme}.png`, route: `#/camera/${encodeURIComponent("wyze:02DE00000004")}`, theme, wait: 7000 },
    { out: `camera-narrow-${theme}.png`, route: `#/camera/${encodeURIComponent("wyze:02DE00000004")}`, theme, size: "1000x1400", wait: 7000 },
    { out: `camera-off-${theme}.png`, route: `#/camera/${encodeURIComponent("wyze:02DE00000006")}`, theme },
    { out: `camera-unsupported-${theme}.png`, route: "#/camera/rtsp%3Ashed", theme, scenario: "states" },
    {
      out: `camera-switcher-${theme}.png`,
      route: `#/camera/${encodeURIComponent("wyze:02DE00000004")}`,
      theme,
      before: `document.querySelector('header [aria-label$="switch to another camera"]').click();`,
      crop: "0,0,640,360",
    },
  ]),
  /** M5.6: Events (hero, filters, list and player), light and dark, and filtered to Driveway's Person events with the Type list open. */
  events: (["dark", "light"] as const).flatMap((theme): Shot[] => [
    { out: `events-${theme}.png`, route: "#/events", theme, size: "1280x1100", wait: 2500 },
    {
      out: `events-filtered-${theme}.png`,
      route: `#/events?camera=${encodeURIComponent("wyze:02DE00000002")}`,
      theme,
      size: "1280x1100",
      wait: 1500,
      before: `document.querySelector('button[aria-label="Type"]').click();
        await new Promise((r) => setTimeout(r, 300));
        [...document.querySelectorAll('[role="listbox"][aria-label="Type"] [role="option"]')].find((o) => o.textContent.startsWith("Person")).click();
        await new Promise((r) => setTimeout(r, 1000));`,
    },
  ]),
  /** M5.7: the today strip on Driveway (the view, the strip cropped, and the narrow layout), light and dark. */
  "today-strip": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const driveway = `#/camera/${encodeURIComponent("wyze:02DE00000002")}`;
    return [
      { out: `today-strip-view-${theme}.png`, route: driveway, theme, wait: 4000 },
      { out: `today-strip-${theme}.png`, route: driveway, theme, wait: 2500, crop: '[data-slot="today-strip"]', cropPad: 12 },
      { out: `today-strip-narrow-${theme}.png`, route: driveway, theme, size: "1000x1400", wait: 2500 },
    ];
  }),
  /** M4.9: Driveway's tile menu (Snapshot, Restart camera…), its hover tools (Snapshot, Spotlight) and Restart's confirm, dark. */
  "tile-tools": [
    { out: "wall-tile-menu-dark.png", theme: "dark", before: tileMenu("Driveway"), crop: "0,0,1280,800" },
    { out: "wall-tile-tools-dark.png", theme: "dark", hover: `[data-camera="wyze:02DE00000002"]`, crop: `[data-camera="wyze:02DE00000002"]`, cropPad: 8 },
    { out: "wall-restart-confirm-dark.png", theme: "dark", before: `${tileMenu("Driveway")}
      await new Promise((r) => setTimeout(r, 300));
      [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.includes("Restart camera")).click();` },
  ],
  /** M8.13: card edits keep live playback and audio running. */
  "camera-storage": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const before = `
      const find = sel => document.querySelector(sel);
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      const assert = (ok, message) => { if (!ok) throw new Error(message); };
      const video = find('video[data-camera-video]');
      const player = video.srcObject, frames = video.getVideoPlaybackQuality().totalVideoFrames;
      assert(player && frames, "expected playing demo video");
      find('[aria-label="Unmute"]').click();
      const overview = () => {
        for (const name of ["motionDetection", "notifications"]) {
          const control = find('[aria-labelledby="control-' + name + '"]');
          assert(control?.ariaChecked === "true" && !control.disabled, "missing quick control " + name);
        }
      };
      const open = async id => {
        const link = find('[data-category="' + id + '"]');
        link.focus();
        link.click();
        await pause(250);
        return link;
      };
      const back = async link => {
        find('header [aria-label="Go back"]').click();
        await pause(250);
        assert(document.activeElement === link, "back lost category focus");
        overview();
      };
      overview();
      const storage = await open("storage");
      const toggle = find('[aria-label="Record to microSD card"]');
      const mode = find('[aria-label="Recording mode"]');
      assert(toggle && mode && find('[role="meter"]').ariaValueNow === "86700", "expected a ready card");
      const press = async label => {
        const button = [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent === label);
        assert(button, "expected confirmation for " + label);
        button.click();
        await pause(400);
      };
      toggle.focus();
      toggle.click();
      await pause(250);
      await press("Cancel");
      assert(toggle.ariaChecked === "true" && document.activeElement === toggle, "cancel must restore focus and keep recording");
      toggle.click();
      await pause(250);
      await press("Stop recording");
      assert(toggle.ariaChecked === "false" && mode.disabled, "disabled recording");
      toggle.click();
      await pause(400);
      assert(toggle.ariaChecked === "true" && !mode.disabled, "recording restored");
      const select = async label => {
        mode.focus();
        mode.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
        await pause(250);
        const option = [...document.querySelectorAll('[role="option"]')].find(el => el.textContent === label);
        assert(option, "expected option " + label);
        option.click();
        await pause(350);
      };
      await select("Events only");
      await press("Record events only");
      assert(mode.textContent === "Events only", "mode did not change after confirmation");
      await select("Continuous");
      assert(mode.textContent === "Continuous", "continuous recording not restored");
      await back(storage);
      const rules = await open("rules");
      assert(find('[data-slot="event-rules"]') && find('[aria-label="Notify about Person"]')?.ariaChecked === "true",
        "missing notification rules after storage edits");
      await back(rules);
      const zone = await open("zone");
      const grid = () => find('[data-video-overlay] [role="group"]');
      assert(grid()?.children.length === 144 && !find("[data-storage]"), "expected Driveway zone");
      await back(zone);
      await open("storage");
      assert(!grid() && find('[aria-label="Recording mode"]')?.textContent === "Continuous", "storage re-entry");
      assert(video === find('video[data-camera-video]') && player === video.srcObject &&
        video.getVideoPlaybackQuality().totalVideoFrames > frames && find('[aria-label="Mute"]'), "playback or audio interrupted");
    `;
    const shot = { route: "#/camera/wyze%3A02DE00000002", theme, wait: 2500, before, crop: "[data-storage]", cropPad: 12 };
    return [
      { ...shot, size: "1280x800", out: `storage-wide-${theme}.png` },
      { ...shot, size: "800x680", out: `storage-narrow-${theme}.png` },
    ];
  }),
  "camera-image": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const check = `
      const find = sel => document.querySelector(sel);
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      const assert = (ok, why) => { if (!ok) throw new Error(why); };
      const video = find("video[data-camera-video]");
      const player = video.srcObject, frames = video.getVideoPlaybackQuality().totalVideoFrames;
      assert(player && frames && find('[aria-label="Unmute"]'), "expected muted demo playback");
      let microphones = 0;
      navigator.mediaDevices.getUserMedia = async () => { microphones++; throw new Error("unexpected microphone request"); };
      const mode = () => {
        const controls = document.querySelectorAll('[aria-label^="Night vision for"]');
        assert(controls.length === 1, "expected exactly one night vision control");
        return controls[0];
      };
      const checkOverview = () => {
        for (const key of ["motionDetection", "notifications", "spotlight"]) {
          const control = find('[aria-labelledby="control-' + key + '"]');
          assert(control && !control.hasAttribute("data-disabled"), "missing overview control " + key);
        }
      };
      const choose = async text => {
        mode().focus();
        mode().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        await pause(150);
        const item = [...document.querySelectorAll('[data-slot="select-item"]')].find(el => el.textContent.trim() === text);
        assert(item, "missing night choice " + text);
        item.click();
        await pause(300);
        assert(mode().textContent.trim() === text, "night mode did not update to " + text);
      };
      const open = async () => { find('[data-category="image"]').click(); await pause(200); };
      checkOverview();
      await choose("Off");
      await open();
      assert(mode().textContent.trim() === "Off" && find('[aria-label^="Switch at"]').disabled && find('[aria-label^="Infrared"]').disabled, "quick mode or dependencies");
      await choose("Auto");
      find('header [aria-label="Go back"]').click();
      await pause(150);
      assert(mode().textContent.trim() === "Auto", "detail change missing from quick controls");
      checkOverview();
      const listening = ${theme === "light"};
      if (listening) find('[aria-label="Unmute"]').click();
      find('[data-category="storage"]').click();
      await pause(300);
      const links = [...document.querySelectorAll('[data-storage] button')].filter(el => el.textContent.trim() === "Image");
      assert(links.length === 1 && !find('[aria-label^="Record sound for"]') &&
        document.querySelectorAll('[data-storage] [role="switch"]').length === 1, "expected one audio link and only the card switch");
      links[0].click();
      await pause(300);
      const record = () => find('[aria-label^="Record sound for"]');
      assert(document.querySelectorAll('[aria-label^="Record sound for"]').length === 1 && record().ariaChecked === "true",
        "Storage did not open the shared recording switch");
      record().focus();
      record().click();
      await pause(250);
      const button = label => [...document.querySelectorAll("button")].find(el => el.textContent.trim() === label);
      assert(document.activeElement === button("Cancel"), "missing safe initial focus");
      button("Cancel").click();
      await pause(350);
      assert(record().getAttribute("aria-checked") === "true", "cancel changed audio");
      assert(document.activeElement === record(), "Cancel did not restore the recording switch");
      record().click();
      await pause(250);
      button("Stop recording sound").click();
      await pause(350);
      assert(record().getAttribute("aria-checked") === "false", "recording did not turn off");
      const camera = video.dataset.cameraVideo;
      const image = await window.cam.execute("camera.settings.get", { camera, group: "image", fresh: true });
      const card = await window.cam.execute("camera.sd.get", { camera });
      assert(image.ok && image.result.fields.recordSound.value === false, "recorded sound readback");
      assert(card.ok && card.result.fields.enabled.value && card.result.fields.mode.value === "continuous", "local recording changed");
      assert(!microphones && find(listening ? '[aria-label="Mute"]' : '[aria-label="Unmute"]') &&
        video === find("video[data-camera-video]") && player === video.srcObject &&
        video.getVideoPlaybackQuality().totalVideoFrames > frames, "playback or microphone changed");
      find('[data-slot="image-settings"]').scrollIntoView({block: "center"});
    `;
    return ["1280x940", "800x940"].map(size => ({
      out: `image-${size}-${theme}.png`, route: "#/camera/wyze%3A02DE00000002", theme, size,
      wait: 2500, before: check, crop: '[data-slot="image-settings"]', cropPad: 10,
    }));
  }),
  /** M8.5: keyboard events and focus/scroll checks in the offscreen demo window. */
  "camera-settings": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const route = "#/camera/wyze%3A02DE00000002";
    const panel = '[data-slot="camera-panel"]';
    const check = `${TYPE_INTO}
      const find = sel => document.querySelector(sel);
      const key = (el, key) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      const assert = (ok, why) => { if (!ok) throw new Error(why); };
      const input = find('input[aria-label="Find a setting"]');
      const video = find('video[data-camera-video]');
      const player = video.srcObject;
      const frames = video.getVideoPlaybackQuality().totalVideoFrames;
      const audio = find('[aria-label="Unmute"]');
      assert(player && frames && audio && !audio.disabled, "expected a playing demo camera");
      audio.click();
      input.focus();
      typeInto('input[aria-label="Find a setting"]', 'no matches');
      await pause(40);
      assert(!find('[data-category]') && find('nav[aria-label="Camera settings"]').innerText.includes("No matching"), "empty search");
      key(input, "Escape");
      await pause(40);
      key(input, "ArrowDown");
      key(document.activeElement, "End");
      const last = document.activeElement;
      assert(last.matches("[data-category]:last-child"), "keyboard navigation");
      const scroller = find('[data-slot="camera-panel"]');
      const view = find('[data-camera-view]');
      scroller.scrollTop = 90;
      view.scrollTop = 420;
      const top = scroller.scrollTop, viewTop = view.scrollTop;
      last.click();
      await pause(60);
      assert(document.activeElement.textContent.includes("Back to"), "detail focus");
      find('header [aria-label="Go back"]').click();
      await pause(60);
      assert(document.activeElement === last && scroller.scrollTop === top && view.scrollTop === viewTop, "restore focus and both scroll positions");
      input.focus();
      typeInto('input[aria-label="Find a setting"]', "  NIGHT vision ");
      await pause(40);
      key(input, "Enter");
      await pause(60);
      assert(find('[aria-label^="Night vision for"]'), "Enter opens first result");
      key(document.activeElement, "Escape");
      await pause(80);
      assert(document.activeElement === input && input.value.includes("NIGHT"), "return to filtered input");
      assert(video === find('video[data-camera-video]') && player === video.srcObject && video.getVideoPlaybackQuality().totalVideoFrames > frames, "playback interrupted");
      assert(find('[aria-label="Mute"]') && find('[data-video-overlay]'), "audio or overlay lost");
    `;
    return [
      { out: `overview-${theme}.png`, route, theme, crop: panel, cropPad: 8 },
      { out: `search-${theme}.png`, route, theme, wait: 3000, before: check, crop: '[data-place="camera-settings"]', cropPad: 10 },
      { out: `narrow-${theme}.png`, route, theme, size: "800x680", wait: 3000,
        before: `${check} key(input, "Enter");`, crop: "0,44,800,345" },
      { out: `switched-${theme}.png`, theme, route: "#/camera/wyze%3A02DE00000004", wait: 2500, crop: panel, cropPad: 8,
        before: `${TYPE_INTO}
          const input = document.querySelector('input[aria-label="Find a setting"]');
          const key = (el, key) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
          const original = location.hash;
          input.focus();
          for (const k of ["ArrowLeft", "m", "]"]) {
            if (!key(input, k)) throw new Error("Search lost " + k);
          }
          typeInto('input[aria-label="Find a setting"]', "ptz");
          await pause(60);
          key(input, "Enter");
          await pause(80);
          if (!document.querySelector('[data-slot="ptz-dpad"]') || !key(document.activeElement, "ArrowLeft")) throw new Error("Pan stole arrow key");
          key(document.activeElement, "]");
          await pause(650);
          if (location.hash === original || document.querySelector('input[aria-label="Find a setting"]')?.value !== "") throw new Error("Camera switch failed");
        ` },
    ];
  }),
  /** M8.8: local drafts, shared quality and uninterrupted playback on both settings pages. */
  "device-playback": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const check = `${TYPE_INTO}
      const find = sel => document.querySelector(sel);
      const assert = (ok, why) => { if (!ok) throw new Error(why); };
      const video = find('video[data-camera-video]');
      const player = video.srcObject;
      const frames = video.getVideoPlaybackQuality().totalVideoFrames;
      assert(player && frames, "expected demo video");
      find('[aria-label="Unmute"]').click();
      const checkPlaying = async () => {
        await pause(350);
        assert(video === find('video[data-camera-video]') && player === video.srcObject &&
          video.getVideoPlaybackQuality().totalVideoFrames > frames && find('[aria-label="Mute"]'), "playback interrupted");
      };
    `;
    const device = `${check}
      find('[data-category="device"]').click();
      await pause(80);
      assert(document.querySelectorAll('[data-camera-details]').length === 1 &&
        document.querySelectorAll('[data-slot="camera-actions"]').length === 1, "duplicate details or actions");
      const input = find('#local-camera-name');
      const edit = async value => { typeInto('#local-camera-name', value); await pause(80); };
      const button = label => [...document.querySelectorAll('aside button')].find(b => b.textContent.trim() === label);
      await edit("Temporary");
      find('header [aria-label="Go back"]').click();
      await pause(220);
      const cancel = [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent === "Cancel");
      assert(cancel, "dirty navigation guard");
      cancel.click();
      await pause(300);
      assert(input.value === "Temporary", "lost draft");
      button("Cancel").click();
      await pause(80);
      assert(document.activeElement === input && input.value === "Driveway", "cancel focus or value");
      await edit("Side gate");
      button("Save").click();
      await pause(350);
      assert(find('header [aria-label^="Side gate:"]'), "rename did not reach switcher");
      await edit("");
      button("Save").click();
      await pause(350);
      assert(find('header [aria-label^="Driveway:"]'), "name did not reset");
      await checkPlaying();
    `;
    const advanced = `${check}
      find('[data-category="advanced"]').click();
      await pause(100);
      assert(find('[aria-label="Stream path"]') && find('[aria-label="Video quality"]'), "missing playback choices");
      await checkPlaying();
      const choose = async (label, value) => {
        const el = find('[aria-label="' + label + '"]');
        el.focus();
        el.click();
        await pause(180);
        const item = [...document.querySelectorAll('[role="option"]')].find(o => o.textContent.trim() === value);
        assert(item, "missing option " + value);
        item.click();
        await pause(500);
      };
      await choose("Video quality", "SD");
      assert(find('[aria-label="Quality"]').textContent === "SD", "quality did not reach control bar");
      await choose("Quality", "HD");
      assert(find('[aria-label="Video quality"]').textContent === "HD", "quality did not reach Advanced");
      await choose("Stream path", "LAN");
      assert(find('[aria-label="Stream path"]').textContent === "LAN", "path pin did not save");
      await choose("Stream path", "Auto");
      assert(find('[aria-label="Stream path"]').textContent === "Auto", "path pin did not clear");
      // Focusing the control bar above the panel can scroll a narrow view back up.
      find('[data-slot="camera-panel"]').scrollIntoView({ block: "start" });
    `;
    return (["wide", "narrow"] as const).flatMap((width): Shot[] => {
      const narrow = width === "narrow";
      return [
        { out: `device-${width}-${theme}.png`, theme, route: "#/camera/wyze%3A02DE00000002", wait: 2200, before: device,
          size: narrow ? "800x1120" : "1280x1200", crop: '[data-slot="camera-panel"]', cropPad: 6 },
        { out: `advanced-${width}-${theme}.png`, theme, route: "#/camera/wyze%3A02DE00000003", wait: 2200, before: advanced,
          size: narrow ? "800x680" : "1280x720", crop: narrow ? "0,44,800,410" : "922,44,358,450" },
      ];
    });
  }),
  "camera-rules": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const route = "#/camera/wyze%3A02DE00000002";
    const crop = '[data-slot="event-rules"]';
    const open = `
      const pause = ms => new Promise(r => setTimeout(r, ms));
      const find = sel => document.querySelector(sel);
      const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
      const video = find('video[data-camera-video]');
      const player = video.srcObject;
      const frames = video.getVideoPlaybackQuality().totalVideoFrames;
      assert(player && frames, "no demo frames");
      find('[aria-label="Unmute"]').click();
      find('[data-category="rules"]').click();
      await pause(180);
      const editor = find('[data-slot="event-rules"]');
      assert(editor.querySelectorAll('[role="checkbox"]').length === 14, "incomplete event matrix");
      const button = text => [...editor.querySelectorAll("button")].find(el => el.innerText === text);
      const person = find('[aria-label="Notify about Person"]');
      person.click();
      await pause(60);
      button("Notifications").click();
      await pause(130);
      assert(find('[role="dialog"]').innerText.includes("Discard changes"), "unguarded draft");
      find('[role="dialog"] button').click();
      await pause(250);
      button("Save").click();
      await pause(150);
      assert(find('[role="dialog"]').innerText.includes("fewer alerts"), "missing reduction confirmation");
      find('[role="dialog"] button').click();
      await pause(250);
      assert(person.getAttribute("aria-checked") === "false", "cancel lost draft");
      button("Cancel").click();
      await pause(100);
      assert(person.getAttribute("aria-checked") === "true" && document.activeElement.matches('[role="switch"]'), "cancel or focus failed");
      find('[aria-label="Record Sound"]').click();
      await pause(80);
      button("Save").click();
      await pause(200);
      const check = await window.cam.execute("camera.settings.get", { camera: "Driveway", group: "rules", fresh: true });
      assert(check.ok && check.result.fields.sound.value && button("Save").disabled, "sound recording not saved");
      assert(find('[aria-label="Sound recording"]').getAttribute("aria-checked") === "true", "sound values disagree");
      assert(video === find('video[data-camera-video]') && player === video.srcObject &&
        video.getVideoPlaybackQuality().totalVideoFrames > frames && find('[aria-label="Mute"]'), "playback or audio lost");
      assert(editor.scrollWidth <= editor.clientWidth, "matrix overflow");
      editor.scrollIntoView({block: "center"});
    `;
    return [
      { out: `rules-wide-${theme}.png`, route, theme, size: "1440x1020", crop, cropPad: 8, wait: 2300, before: open },
      { out: `rules-narrow-${theme}.png`, route, theme, size: "800x960", crop, cropPad: 8, wait: 2300,
        before: open + `find('[aria-label="Notify about Pet"]').click();` },
    ];
  }),
  /** Lighting edits never switch the lamp or interrupt the synthetic stream. */
  "camera-lights": (["dark", "light"] as const).flatMap((theme): Shot[] =>
    (["wide", "narrow"] as const).map(width => {
      const narrow = width === "narrow";
      return {
        out: `lighting-${width}-${theme}.png`, theme, size: narrow ? "780x760" : "1280x840", wait: 2400,
        route: "#/camera/wyze%3A02DE0000000" + (narrow ? "2" : "3"), crop: '[data-slot="camera-panel"]', cropPad: 6,
        before: `${TYPE_INTO}
          const find = sel => document.querySelector(sel);
          const assert = (ok, why) => { if (!ok) throw new Error(why); };
          const click = async (scope, name) => {
            const el = [...document.querySelectorAll(scope + ' button')].find(b => b.textContent.trim() === name);
            assert(el && !el.disabled, "missing button " + name);
            el.click();
            await pause(320);
          };
          const video = find('video[data-camera-video]');
          const player = video.srcObject;
          const frames = video.getVideoPlaybackQuality().totalVideoFrames;
          assert(player && frames, "expected demo playback");
          find('[aria-label="Unmute"]').click();
          const openPage = async id => {
            const links = document.querySelectorAll('[data-category="' + id + '"]');
            assert(links.length === 1, "expected one category for " + id);
            links[0].click();
            await pause(250);
          };
          if (${narrow}) {
            for (const [id, selector] of [["storage", '[aria-label="Record to microSD card"]'], ["image", '[aria-label^="Record sound for"]']]) {
              await openPage(id);
              assert(find(selector)?.ariaChecked === "true", "missing recording setting in " + id);
              find('header [aria-label="Go back"]').click();
              await pause(250);
              assert(!find('[role="dialog"]'), "unexpected confirmation leaving " + id);
            }
          }
          await openPage("lights");
          const output = () => find('aside [data-slot="camera-controls"] [role="switch"]');
          const checked = el => el.getAttribute('aria-checked') === 'true';
          const vehicle = () => find('[aria-label="Vehicle"][role="checkbox"]');
          assert(checked(vehicle()) && !checked(output()), "wrong initial light state");
          assert(!!find('[aria-label="Ambient light"]') === ${!narrow}, "wrong ambient capability");
          vehicle().click();
          await pause(100);
          find('header [aria-label="Go back"]').click();
          await pause(250);
          await click('[role="dialog"]', "Cancel");
          await click('[data-light-policy]', "Save");
          await click('[role="dialog"]', "Cancel");
          assert(!checked(vehicle()), "lost draft on cancelled confirmation");
          await click('[data-light-policy]', "Cancel");
          assert(document.activeElement === find('[aria-label="Brightness"]') && checked(vehicle()), "cancel value or focus");
          vehicle().click();
          await pause(100);
          await click('[data-light-policy]', "Save");
          await click('[role="dialog"]', "Save lighting");
          assert(!checked(vehicle()) && !checked(output()) && !find('[data-light-policy] [role="status"]'), "policy save");
          const current = await window.cam.execute("camera.settings.get", { camera: "${narrow ? "Driveway" : "Backyard"}", group: "lights", fresh: true });
          assert(current.ok && current.result.fields.custom.value.join() === "person" &&
            current.result.fields.${narrow ? "spotlight" : "floodlight"}.value === false, "policy changed lamp");
          const expected = { mode: "auto", brightness: "high", trigger: "custom", custom: ["person"], ...(${!narrow} && { ambient: true }) };
          find('[aria-label="Pet"][role="checkbox"]').click();
          await pause(100);
          const other = await window.cam.execute("camera.light_policy.set", {
            camera: current.result.camera, expected, policy: { ...expected, brightness: "low" },
          });
          assert(other.ok, "external edit");
          await click('[data-light-policy]', "Save");
          assert(find('[data-light-policy] [role="alert"]')?.textContent.includes("Lighting changed") &&
            find('[data-light-policy]').innerText.includes("Saved · Low"), "stale draft overwrote another edit");
          await click('[data-light-policy]', "Cancel");
          assert(find('[aria-label="Brightness"]').textContent.includes("Low"), "stale draft did not reload");
          output().click();
          await pause(400);
          assert(checked(output()) && !checked(vehicle()), "manual output");
          output().click();
          await pause(400);
          assert(!checked(output()) && !find('[role="dialog"]'), "unexpected manual output state or confirmation");
          assert(player === video.srcObject && video === find('video[data-camera-video]') &&
            video.getVideoPlaybackQuality().totalVideoFrames > frames && find('[aria-label="Mute"]'), "interrupted playback");
          find('[aria-label="Mute"]').click();
          find('[data-slot="camera-panel"]').scrollIntoView({ block: "start" });
        `,
      };
    })),
  /** M4.7: the Camera panel's Controls and Actions (Driveway has every control; Living room is off) and each confirm, light and dark. */
  "camera-controls": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const driveway = `#/camera/${encodeURIComponent("wyze:02DE00000002")}`;
    const panel = (out: string, route: string): Shot => ({ out: `camera-panel-${out}-${theme}.png`, route, theme, size: "1280x1300", crop: '[data-slot="camera-panel"]', cropPad: 8 });
    const confirm = (out: string, click: string): Shot => ({
      out: `camera-confirm-${out}-${theme}.png`,
      route: driveway,
      theme,
      before: click,
      crop: '[data-slot="dialog-popup"]',
      cropPad: 24,
    });
    const action = (label: string) => `[...document.querySelectorAll('[data-slot="camera-actions"] button')].find((b) => b.textContent.includes(${JSON.stringify(label)})).click();`;
    const off = (key: string) => `document.querySelector('[aria-labelledby="control-${key}"]').click();`;
    return [
      panel("controls", driveway),
      panel("off", `#/camera/${encodeURIComponent("wyze:02DE00000006")}`),
      confirm("motion", off("motionDetection")),
      confirm("notifications", off("notifications")),
      confirm("siren", action("Sound siren")),
      confirm("restart", action("Restart camera")),
      confirm("off", action("Turn off camera")),
    ];
  }),
  /** M4.8: Pan and tilt on Nursery: the section, Pan left held, and the crosshair while dragging the video left, light and dark. */
  ptz: (["dark", "light"] as const).flatMap((theme): Shot[] => [
    { out: `ptz-section-${theme}.png`, route: `#/camera/${encodeURIComponent("wyze:02DE00000004")}`, theme, wait: 3000, before: `document.querySelector('[data-category="pan"]').click();`, crop: '[data-place="pan-and-tilt"]', cropPad: 12 },
    {
      out: `ptz-held-${theme}.png`,
      route: `#/camera/${encodeURIComponent("wyze:02DE00000004")}`,
      theme,
      wait: 3000,
      before: `document.querySelector('[data-category="pan"]').click();
        await new Promise(r => requestAnimationFrame(r));
        document.querySelector('[aria-label="Pan left"]').dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 7 }));`,
      crop: '[data-place="pan-and-tilt"]',
      cropPad: 12,
    },
    {
      out: `ptz-drag-${theme}.png`,
      route: `#/camera/${encodeURIComponent("wyze:02DE00000004")}`,
      theme,
      wait: 7000,
      before: `const box = document.querySelector('[data-slot="camera-video-column"] [data-camera]');
        const r = box.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        box.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, pointerId: 9, clientX: x, clientY: y }));
        box.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, buttons: 1, pointerId: 9, clientX: x - 80, clientY: y + 10 }));`,
      crop: '[data-slot="camera-video-column"]',
    },
  ]),
  /** M5.12: the topbar at 1000px on the wall and on Camera, and the Backyard tile's Floodlight tool. */
  "m4-carryovers": [
    { ...topbar("dark", "#/", "wall-1000"), size: "1000x700", wait: 2000 },
    { ...topbar("dark", `#/camera/${encodeURIComponent("wyze:02DE00000003")}`, "camera-1000"), size: "1000x700", wait: 2000 },
    { out: "wall-tile-floodlight-dark.png", theme: "dark", wait: 2000, hover: `[data-camera="wyze:02DE00000003"]`, crop: `[data-camera="wyze:02DE00000003"]`, cropPad: 8 },
  ],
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
  /** M5.8: Front door's tile with Motion from its event 4s ago (demo states), and the topbar's unseen count (last seen an hour ago), light and dark. */
  "wall-motion": (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const seenHourAgo = `localStorage.setItem("cam-ui:events-seen:v1", JSON.stringify({ lastSeen: new Date(Date.now() - 3_600_000).toISOString() }));
    setTimeout(() => location.reload(), 0);`;
    return [
      { out: `wall-tile-motion-${theme}.png`, theme, scenario: "states", wait: 7000, crop: `[data-camera="wyze:02DE00000001"]`, cropPad: 8 },
      { out: `topbar-events-unseen-${theme}.png`, theme, scenario: "states", before: seenHourAgo, wait: 2000, crop: "header" },
    ];
  }),
  /**
   * M6.10: Driveway (on Wyze cloud after 5 failed LAN tries) in Details and its tile badge, Garage offline
   * with Try Wyze cloud (Camera view and wall tile), Backyard's Stream path choice in Settings, and Driveway's Logo switch, light and dark.
   */
  paths: (["dark", "light"] as const).flatMap((theme): Shot[] => {
    const driveway = `#/camera/${encodeURIComponent("wyze:02DE00000002")}`;
    const garage = `#/camera/${encodeURIComponent("wyze:02DE00000005")}`;
    const openPathMenu = `const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      await pause(600);
      const row = [...document.querySelectorAll('[data-slot="camera-row"]')].find((r) => r.textContent.includes("Backyard"));
      row.querySelector('[aria-label^="Options for"]').click();
      await pause(400);
      const sub = [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.startsWith("Stream path"));
      sub.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
      sub.click();
      await pause(400);`;
    return [
      { out: `paths-details-${theme}.png`, route: driveway, theme, size: "1280x1300", wait: 3000, crop: '[data-camera-details]', cropPad: 12 },
      { out: `paths-badge-${theme}.png`, theme, wait: 7000, hover: `[data-camera="wyze:02DE00000002"]`, crop: `[data-camera="wyze:02DE00000002"]`, cropPad: 8 },
      { out: `paths-offline-${theme}.png`, route: garage, theme, wait: 2000 },
      // M6.10-fix: Garage's offline tile on the wall with Retry and Try Wyze cloud.
      { out: `paths-offline-tile-${theme}.png`, theme, wait: 3000, crop: `[data-camera="wyze:02DE00000005"]`, cropPad: 8 },
      { out: `paths-logo-${theme}.png`, route: driveway, theme, size: "1280x1300", wait: 2000, before: `document.querySelector('[data-category="image"]').click();`, crop: '[data-slot="camera-controls"]', cropPad: 12 },
      { out: `paths-settings-${theme}.png`, route: "#/settings", theme, size: "1280x4400", before: openPathMenu, wait: 300, crop: "#settings-cameras", cropPad: 16 },
    ];
  }),
};

/** Right-clicks a tile (by camera name), opening its tile menu at the tile's centre. */
function tileMenu(name: string): string {
  return `const tile = document.querySelector('[data-camera][aria-label^=${JSON.stringify(name)}]');
    const r = tile.getBoundingClientRect();
    tile.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));`;
}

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

/** M8.9: exercise a Pan camera with Talk, including strokes across skipped cells. */
function zoneShots(theme: "dark" | "light"): Shot[] {
  const route = "#/camera/wyze%3A02DE00000004";
  const before = readFileSync(new URL("./zone.js", import.meta.url), "utf8");
  return [
    { out: `zone-wide-${theme}.png`, route, theme, wait: 2600, before, crop: "4,42,1272,518" },
    { out: `zone-narrow-${theme}.png`, route, theme, wait: 2600, size: "800x1060",
      before: `document.querySelector('[data-category="zone"]').click();`, crop: "4,42,792,1000" },
  ];
}
