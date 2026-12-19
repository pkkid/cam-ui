#!/usr/bin/env node
/**
 * Invisible UI checks and screenshots (docs/testing.md#screenshots), ported
 * from Mesh UI. Launches the built app in demo mode with no window on the
 * desktop, drives it over the DevTools protocol and saves PNGs. This is how
 * agents look at the UI.
 *
 *   pnpm ui:shot --route '#/events' --out events.png
 *   pnpm ui:shot --route '#/' --crop header --theme light --out topbar-light.png
 *   pnpm ui:shot --set shell --out-dir shots/
 *   pnpm ui:shot --live --out no-account.png
 *
 * Options (each also a field of a --shots or --set entry, which override them):
 *   --route <hash>       route to open, e.g. '#/events' (default '#/', the wall)
 *   --theme light|dark   appearance (default dark)
 *   --theme-file <json>  a theme file exported from Cam UI, Mesh UI or T3 Code (one theme or an
 *                        array), installed as custom themes for the shot. Default
 *                        test/ui-shots/themes/gruvbox-hard.json (Gruvbox Hard, the maintainer's
 *                        theme); "none" for the app's default theme (Classic)
 *   --theme-id <id>      theme palette id (default: the first in the theme file, else the app default)
 *   --size <WxH>         viewport size (default 1280x800, the window size)
 *   --scale <n>          device scale factor (default 1)
 *   --crop <what>        crop to a CSS selector's box ('header' is the topbar) or to x,y,w,h
 *   --crop-pad <px>      pixels kept around a selector crop (default 0)
 *   --scenario <name>    demo scenario for demo.scenario.set, when the engine has it (default "default")
 *   --before <js>        JS run in the page before the shot, awaited (click, open a popover)
 *   --hover <selector>   move the pointer to the centre of this element before the shot (real :hover)
 *   --drag-from <selector>  hold a drag from this element to --hover during capture (demo only)
 *   --wait <ms>          settle time after load and after --before (default 600)
 *   --out <file.png>     output path (default ui-shot.png)
 * Run options:
 *   --set <name>         a named shot list from test/ui-shots/shots.ts
 *   --shots <list.json>  several shots in one run: [{ "out", "route", "theme", ... }]
 *   --out-dir <dir>      base folder for relative "out" paths
 *   --live               start without demo, on a fresh user data dir where no camera account
 *                        is signed in, so the wall shows "No camera account yet"; never
 *                        signs in and never calls a brand
 *   --build | --no-build force or skip the build (default: build when src/ is newer)
 *   --keep               keep the temp user data dir and print it
 *
 * No window is ever shown: the app runs with CAM_UI_HEADLESS=1, which renders
 * its window offscreen and never shows it, and on Linux also with DISPLAY and
 * WAYLAND_DISPLAY removed and `--ozone-platform=headless`, so it cannot reach
 * the desktop's display server at all. Every run uses a temp user data dir and
 * XDG_CONFIG_HOME (deleted afterwards), never the real config dir or a camera.
 *
 * Exits non-zero when the renderer logs errors or throws, printing them.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const THEME_KEY = "cam-ui:theme:v1";
const CUSTOM_THEMES_KEY = "cam-ui:themes:v1";
const DEFAULT_THEME_FILE = "test/ui-shots/themes/gruvbox-hard.json";
const LIMITS_NOTE =
  "Headless shots cannot show the native window controls (Linux and Windows overlay, macOS traffic lights) " +
  "or native popups such as an open <select> list. Capture the in-page equivalent or document the limitation.";

function log(msg) {
  process.stdout.write(`[ui-shot] ${msg}\n`);
}

// ---------------------------------------------------------------------------
// Arguments

const SHOT_KEYS = {
  route: "route",
  theme: "theme",
  "theme-id": "themeId",
  "theme-file": "themeFile",
  size: "size",
  scale: "scale",
  crop: "crop",
  "crop-pad": "cropPad",
  scenario: "scenario",
  before: "before",
  hover: "hover",
  "drag-from": "dragFrom",
  wait: "wait",
  out: "out",
};
const FLAGS = new Set(["live", "build", "no-build", "keep", "help"]);

function parseArgs(argv) {
  const opts = { shot: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (FLAGS.has(name)) {
      opts[name] = true;
      continue;
    }
    const value = inline ?? argv[++i];
    if (value === undefined) throw new Error(`--${name} needs a value`);
    if (name in SHOT_KEYS) opts.shot[SHOT_KEYS[name]] = value;
    else if (name === "shots") opts.shots = value;
    else if (name === "set") opts.set = value;
    else if (name === "out-dir") opts.outDir = value;
    else throw new Error(`Unknown option --${name}`);
  }
  return opts;
}

/** Fills in defaults and checks one shot. */
function normaliseShot(raw, { outDir }) {
  const shot = {
    route: "#/",
    theme: "dark",
    themeId: null,
    themeFile: DEFAULT_THEME_FILE,
    size: "1280x800",
    scale: 1,
    crop: null,
    cropPad: 0,
    scenario: null,
    before: null,
    hover: null,
    wait: 600,
    out: "ui-shot.png",
    ...Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined && v !== null)),
  };
  if (!shot.route.startsWith("#")) shot.route = `#${shot.route.startsWith("/") ? "" : "/"}${shot.route}`;
  if (shot.theme !== "light" && shot.theme !== "dark") throw new Error(`theme must be light or dark, got ${shot.theme}`);
  const m = /^(\d+)x(\d+)$/.exec(String(shot.size));
  if (!m) throw new Error(`size must look like 1280x800, got ${shot.size}`);
  shot.width = Number(m[1]);
  shot.height = Number(m[2]);
  shot.scale = Number(shot.scale);
  shot.wait = Number(shot.wait);
  shot.cropPad = Number(shot.cropPad);
  if (!(shot.scale > 0) || !(shot.wait >= 0) || !(shot.cropPad >= 0)) throw new Error("scale must be > 0, wait and crop-pad >= 0");
  if (shot.crop) {
    const box = /^(\d+),(\d+),(\d+),(\d+)$/.exec(String(shot.crop));
    shot.cropBox = box ? { x: Number(box[1]), y: Number(box[2]), width: Number(box[3]), height: Number(box[4]) } : null;
  }
  shot.out = resolve(outDir ?? process.cwd(), shot.out);
  if (shot.themeFile && shot.themeFile !== "none") {
    // A theme file entry is the stored theme plus `version` and `name` for `label` (lib/vscodeTheme.ts serializeThemeFile).
    const file = JSON.parse(readFileSync(resolve(root, shot.themeFile), "utf8"));
    shot.customThemes = (Array.isArray(file) ? file : [file]).map(({ version: _v, name, ...rest }) => ({ ...rest, label: name }));
    if (!shot.customThemes.length) throw new Error(`${shot.themeFile} has no themes`);
    shot.themeId ??= shot.customThemes[0].id;
    if (!shot.customThemes.some((t) => t.id === shot.themeId)) throw new Error(`${shot.themeFile} has no theme ${shot.themeId}`);
  }
  return shot;
}

async function loadSet(name) {
  const { SHOTS } = await import(pathToFileURL(join(root, "test/ui-shots/shots.ts")).href);
  const list = SHOTS[name];
  if (!list) throw new Error(`No shot set "${name}" in test/ui-shots/shots.ts (have: ${Object.keys(SHOTS).join(", ")})`);
  return list;
}

// ---------------------------------------------------------------------------
// Build

function newestMtime(paths) {
  let newest = 0;
  const walk = (p) => {
    if (!existsSync(p)) return;
    const st = statSync(p);
    if (st.isDirectory()) for (const e of readdirSync(p)) walk(join(p, e));
    else newest = Math.max(newest, st.mtimeMs);
  };
  for (const p of paths) walk(p);
  return newest;
}

/** The normal build in out/, rebuilt when anything under src/ is newer. */
async function ensureBuild({ force, skip }) {
  const outDir = join(root, "out");
  const main = join(outDir, "main/index.js");
  if (skip) {
    if (!existsSync(main)) throw new Error(`No build at ${main}; drop --no-build.`);
    return outDir;
  }
  const sources = [join(root, "src"), join(root, "electron.vite.config.ts"), join(root, "package.json")];
  if (!force && existsSync(main) && statSync(main).mtimeMs >= newestMtime(sources)) {
    log(`reusing build in ${outDir}`);
    return outDir;
  }
  log("building out/...");
  const { build } = await import("electron-vite");
  await build({ root, logLevel: "warn" });
  return outDir;
}

// ---------------------------------------------------------------------------
// DevTools protocol

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let next = 1;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id && pending.has(msg.id)) {
      const { done, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else done(msg.result);
    } else if (msg.method) {
      for (const l of listeners) l(msg);
    }
  });
  // A crashed renderer closes the socket: fail every pending call so cleanup runs.
  ws.addEventListener("close", () => {
    for (const { reject } of pending.values()) reject(new Error("DevTools connection closed (renderer crashed?)"));
    pending.clear();
  });
  const open = new Promise((done, reject) => {
    ws.addEventListener("open", () => done());
    ws.addEventListener("error", () => reject(new Error("DevTools connection failed")));
  });
  return {
    open,
    on: (l) => listeners.push(l),
    send: (method, params = {}) =>
      new Promise((done, reject) => {
        const id = next++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} timed out after 30s`));
        }, 30_000);
        const settle = (fn) => (v) => {
          clearTimeout(timer);
          fn(v);
        };
        pending.set(id, { done: settle(done), reject: settle(reject) });
        ws.send(JSON.stringify({ id, method, params }));
      }),
    close: () => ws.close(),
  };
}

async function evaluate(session, expression) {
  const { result, exceptionDetails } = await session.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Waits until the page has rendered the app and the bridge is there. */
async function waitForApp(session) {
  const deadline = Date.now() + 20_000;
  let state = null;
  while (Date.now() < deadline) {
    state = await evaluate(
      session,
      `({ ready: document.readyState, rendered: (document.getElementById("root")?.childElementCount ?? 0) > 0, bridge: typeof window.cam?.execute === "function" })`,
    ).catch(() => null);
    if (state?.ready === "complete" && state.rendered && state.bridge) {
      await evaluate(session, `document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))`);
      return;
    }
    await sleep(100);
  }
  throw new Error(`The app did not render: ${JSON.stringify(state)}`);
}

async function execute(session, id, params) {
  const res = await evaluate(session, `window.cam.execute(${JSON.stringify(id)}, ${JSON.stringify(params)})`);
  if (!res?.ok) throw new Error(`${id} failed: ${JSON.stringify(res?.error)}`);
  return res.result;
}

// ---------------------------------------------------------------------------
// App

/** The child env: never a display server, never the real config. */
function childEnv({ userData, xdg, live }) {
  const env = { ...process.env, CAM_UI_HEADLESS: "1", CAM_UI_USER_DATA_DIR: userData, XDG_CONFIG_HOME: xdg };
  for (const k of ["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "CAM_UI_DEMO"]) delete env[k];
  if (process.platform === "linux") {
    delete env.DISPLAY;
    delete env.WAYLAND_DISPLAY;
  }
  if (!live) env.CAM_UI_DEMO = "1";
  return env;
}

function launch({ outDir, userData, env, live }) {
  const electron = createRequire(import.meta.url)("electron");
  const args = [join(outDir, "main/index.js"), `--user-data-dir=${userData}`, "--remote-debugging-port=0", ...(live ? [] : ["--demo"])];
  if (process.platform === "linux") {
    // Headless ozone has a 1x1 screen unless told otherwise, and no GPU.
    args.push("--ozone-platform=headless", "--ozone-override-screen-size=3840,2160", "--disable-gpu");
    // Headless ozone has no mouse, so (hover: hover) is false and every Tailwind hover: style is off. Report a mouse.
    args.push("--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4");
  }
  const child = spawn(electron, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const endpoint = new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error(`No DevTools endpoint after 30s\n${output}`)), 30_000);
    const onData = (d) => {
      output += d;
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(output);
      if (m) {
        clearTimeout(timer);
        done(m[1]);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code, signal) => reject(new Error(`App exited early (${signal ?? code})\n${output}`)));
  });
  return { child, endpoint, output: () => output };
}

async function pageTarget(browserWs) {
  const http = browserWs.replace(/^ws:\/\/([^/]+)\/.*$/, "http://$1");
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const targets = await (await fetch(`${http}/json/list`)).json();
    const page = targets.find((t) => t.type === "page" && t.url.startsWith("file:"));
    if (page) return page;
    await sleep(250);
  }
  throw new Error("The window never loaded the app page.");
}

/** On Linux, read the running app's env back to prove it has no display. */
function displayCheck(pid) {
  if (process.platform !== "linux") return "offscreen window, never shown";
  try {
    const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    const leaked = env.filter((e) => /^(DISPLAY|WAYLAND_DISPLAY)=/.test(e));
    if (leaked.length) throw new Error(`The app has a display in its env: ${leaked.join(", ")}`);
    return "app env has no DISPLAY or WAYLAND_DISPLAY, ozone headless, offscreen window, never shown";
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("The app has")) throw err;
    return "offscreen window, never shown (could not read /proc env)";
  }
}

function stop(child) {
  return new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.on("exit", () => {
      clearTimeout(timer);
      done();
    });
    child.kill();
  });
}

/** The capture clip for a shot's crop, or null for the whole viewport. */
async function cropClip(session, shot, errors) {
  if (!shot.crop) return null;
  if (shot.cropBox) return { ...shot.cropBox, scale: 1 };
  const box = await evaluate(
    session,
    `(() => { const r = document.querySelector(${JSON.stringify(shot.crop)})?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })()`,
  );
  if (!box || box.width <= 0 || box.height <= 0) {
    errors.push(`--crop found no visible element for ${shot.crop} in ${shot.out}`);
    return null;
  }
  const pad = shot.cropPad;
  const x = Math.max(0, Math.floor(box.x - pad));
  const y = Math.max(0, Math.floor(box.y - pad));
  const width = Math.min(shot.width - x, Math.ceil(box.width + pad * 2));
  const height = Math.min(shot.height - y, Math.ceil(box.height + pad * 2));
  return { x, y, width, height, scale: 1 };
}

async function takeShot(session, shot, { live, errors, commands }) {
  if (shot.dragFrom && (live || !shot.hover)) throw new Error("--drag-from needs --hover and demo mode");
  const mark = errors.length;
  await session.send("Emulation.setDeviceMetricsOverride", { width: shot.width, height: shot.height, deviceScaleFactor: shot.scale, mobile: false });
  await session.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: shot.theme }] });
  // Demo: start every shot from the named scenario, so earlier shots or --before writes do not leak into it.
  if (!live && commands.has("demo.scenario.set")) await execute(session, "demo.scenario.set", { scenario: shot.scenario ?? "default" });
  else if (shot.scenario) errors.push(`--scenario ${shot.scenario}: this engine has no demo.scenario.set`);
  // View state (theme, shortcuts) starts fresh for every shot too.
  const theme = { mode: shot.theme, ...(shot.themeId ? { themeId: shot.themeId } : {}) };
  const custom = shot.customThemes ? `localStorage.setItem(${JSON.stringify(CUSTOM_THEMES_KEY)}, ${JSON.stringify(JSON.stringify(shot.customThemes))}); ` : "";
  await evaluate(session, `localStorage.clear(); ${custom}localStorage.setItem(${JSON.stringify(THEME_KEY)}, ${JSON.stringify(JSON.stringify(theme))}); location.hash = ${JSON.stringify(shot.route)}`);
  await session.send("Page.reload");
  await sleep(100);
  await waitForApp(session);
  // The router sends unknown paths to the wall, which would silently shoot the wrong view.
  const landed = await evaluate(session, "location.hash");
  if (landed !== shot.route && !(shot.route === "#/" && landed === "")) errors.push(`route ${shot.route} is not a view; the app went to ${landed}`);
  await sleep(shot.wait);
  if (shot.before) {
    try {
      await evaluate(session, `(async () => { ${shot.before}\n})()`);
    } catch (err) {
      errors.push(`--before failed for ${shot.out}: ${err instanceof Error ? err.message : String(err)}`);
    }
    await sleep(shot.wait);
  }
  let dragStart;
  if (shot.hover) {
    const centre = selector => evaluate(session, `(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
    const box = await centre(shot.hover);
    if (box) {
      if (shot.dragFrom) {
        dragStart = await centre(shot.dragFrom);
        if (!dragStart) throw new Error(`--drag-from found no element for ${shot.dragFrom}`);
        await session.send("Input.dispatchMouseEvent", { type: "mousePressed", ...dragStart, button: "left", buttons: 1, clickCount: 1 });
      }
      await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...box, buttons: dragStart ? 1 : 0 });
      await sleep(150);
    } else errors.push(`--hover found no element for ${shot.hover} in ${shot.out}`);
  }
  const clip = await cropClip(session, shot, errors);
  const { data } = await session.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, ...(clip ? { clip } : {}) });
  if (dragStart) await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...dragStart, button: "left", buttons: 0, clickCount: 1 });
  mkdirSync(dirname(shot.out), { recursive: true });
  writeFileSync(shot.out, Buffer.from(data, "base64"));
  const failed = errors.length > mark ? ` (${errors.length - mark} error(s))` : "";
  const what = [shot.route, shot.theme, shot.themeId, `${shot.width}x${shot.height}`, shot.crop && `crop ${shot.crop}`, shot.scenario].filter(Boolean).join(" ");
  log(`saved ${shot.out} [${what}]${failed}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
    process.stdout.write(`${/\/\*\*([\s\S]*?)\*\//.exec(src)[1].replace(/^ \* ?/gm, "")}\n`);
    return 0;
  }
  const live = Boolean(opts.live);
  const list = opts.set ? await loadSet(opts.set) : opts.shots ? JSON.parse(readFileSync(resolve(opts.shots), "utf8")) : [{}];
  if (!Array.isArray(list) || !list.length) throw new Error("--shots must be a non-empty JSON array");
  const shots = list.map((s) => normaliseShot({ ...opts.shot, ...s }, { outDir: opts.outDir }));
  const outDir = await ensureBuild({ force: opts.build, skip: opts["no-build"] });

  const scratch = mkdtempSync(join(tmpdir(), "cam-ui-shot-"));
  const userData = join(scratch, "user-data");
  const xdg = join(scratch, "xdg-config");
  mkdirSync(userData, { recursive: true });
  mkdirSync(xdg, { recursive: true });
  const env = childEnv({ userData, xdg, live });
  const app = launch({ outDir, userData, env, live });
  const errors = [];
  try {
    const page = await pageTarget(await app.endpoint);
    log(`invisible: ${displayCheck(app.child.pid)}`);
    log(live ? "live mode: no camera account is signed in" : "demo mode");
    const session = cdp(page.webSocketDebuggerUrl);
    await session.open;
    session.on((msg) => {
      if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
      if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") errors.push(`${msg.params.entry.text}${msg.params.entry.url ? ` (${msg.params.entry.url})` : ""}`);
    });
    await session.send("Runtime.enable");
    await session.send("Log.enable");
    await session.send("Page.enable");
    // Reload with the listeners on, so errors during startup are caught.
    await session.send("Page.reload");
    await sleep(100);
    await waitForApp(session);
    const commands = new Set((await evaluate(session, "window.cam.commands()")).map((c) => c.id));
    for (const shot of shots) await takeShot(session, shot, { live, errors, commands });
    session.close();
  } finally {
    await stop(app.child);
    if (opts.keep) log(`scratch kept: ${scratch}`);
    else rmSync(scratch, { recursive: true, force: true });
  }
  log(`note: ${LIMITS_NOTE}`);
  if (errors.length) {
    process.stderr.write(`[ui-shot] renderer errors:\n${errors.map((e) => `  ${e}`).join("\n")}\n`);
    return 1;
  }
  log("ok");
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  process.stderr.write(`[ui-shot] FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
