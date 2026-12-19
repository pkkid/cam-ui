#!/usr/bin/env node
/**
 * The "main and streamd together" smoke test (docs/testing.md#layers).
 * Starts the built app headless in demo mode with a throwaway user data
 * dir, lets the wall play over WebRTC from the real `cam-ui-streamd`, and
 * checks through the DevTools protocol that video frames are decoded. Then
 * it closes the window and checks the stream server exited with the app.
 *
 *   pnpm test:e2e                       the vitest wrapper (test/e2e/streamd-smoke.test.ts)
 *   node scripts/e2e-smoke.mjs          this check on its own
 *
 * Options:
 *   --root <dir>       the app to run: a checkout with out/ and resources/bin/ (default: this repo).
 *                      The test points it at staged copies with no binary or a frameless one.
 *   --build | --no-build
 *                      force or skip building out/ and resources/bin/ (default: build out/ when
 *                      src/ is newer, and streamd when it is missing). Only for the default root.
 *   --timeout <ms>     how long to wait for FRAMES decoded frames once a player is connected
 *                      (default 15000)
 *   --json             print one JSON result line at the end
 *
 * Frames are read the way a person would see them: from the wall's tile
 * `<video data-camera-video>` (getVideoPlaybackQuality), once a tile's
 * player has connected (`data-rtc="waiting"` or `"live"`, src/renderer/src/features/wall).
 * The page only uses the app's own player, which signals through
 * `window.cam.execute("stream.connect")`; it never sees the stream
 * server's port or token.
 *
 * `--fake` runs live mode against the fake Wyze (test/fake-wyze/, started
 * in this process on a random 127.0.0.1 port, `CAM_UI_FAKE_ORIGIN` set as
 * `pnpm dev:fake` does; the run refuses to start the app without that
 * loopback origin) instead of demo mode. It signs in the way a person
 * does, from Settings, Camera accounts, with an account that asks for a
 * code (`totp@example.com`, 123456), waits for Cameras found, opens the
 * wall and checks frames as above. Then it signs out (Sign out…, confirmed)
 * and checks the stream server process exited (the last account signed
 * out) and none runs under the app after the wall opens again, no tile
 * video, and the brand's secrets are gone from session.json (only the
 * camera id key may stay, as a section no longer than that key alone). While
 * signed in it reads streamd's own camera count (its `cameras` log line,
 * through a wrapper in a staged copy of the app). With a real keychain the section must exist while signed
 * in; without one (memory only) session.json must never be written. The
 * app is quit last; in demo mode streamd must exit with it.
 *   --break-signin     the fake answers 500 to every sign-in, so the run must fail
 *                      (proves the check fails when sign-in breaks)
 *   --camera           with --fake, before signing out: open Den from the wall (double-click its
 *                      tile), turn its motion detection on and see the fake's P1047 and P1001
 *                      change, take a snapshot into a temp folder (settings.json's snapshotDir),
 *                      restart it through the confirm and see the fake take the restart and the
 *                      tile play again, then press Pan right on the Pan camera's D-pad and see
 *                      no failure, and send it camera.ptz.goto: the fake plays every camera as
 *                      a demo clip, keeping ptz=true for the Pan camera, so the stream server
 *                      moves its demo position and answers ok (a camera without ptz gets 501)
 *   --break-control    with --camera: the fake refuses every set_property (the control must fail)
 *   --break-confirm    with --camera: answer the restart's confirm with Cancel (no restart must happen)
 *   --break-snapshot   with --camera: the snapshot folder is a file (no snapshot can be saved)
 *   --events           with --fake (not with --camera), before signing out: Events, on the fake's
 *                      events (it serves the demo's Front door clip and a JPEG of it). Last seen is
 *                      set a day back first (localStorage, then a reload), so the topbar counts
 *                      unseen events; the app runs in a time zone whose midnight falls between each
 *                      camera's events; opening Events from the topbar must clear the count and list
 *                      every event of event.list under its own day (Today, Yesterday), with decoded thumbnails; the
 *                      Camera filter narrows to one camera; selecting an event plays its clip
 *                      (its source, videoWidth, decoded frames, currentTime past 0.5 s and moving); Save clip writes the
 *                      fake's MP4, mode 600, into a temp folder (settings.json's snapshotDir); Open
 *                      camera, then a today strip thumbnail, opens Events at that event
 *   --break-list       with --events: the fake answers 500 to every event list (Events lists nothing)
 *   --break-player     with --events: the fake's clip becomes a bare `ftyp` box (no frames to decode)
 *   --break-save       with --events: the clip folder is a file (no clip can be saved)
 *   --paths            with --fake (not with --camera or --events), before signing out: stream paths.
 *                      The run builds the fake KVS peer (streamd/cmd/fake-kvs) into its temp dir and
 *                      starts it on a random 127.0.0.1 port; the fake Wyze points get-streams at it
 *                      and makes Kitchen (a Cam v3) unreachable on TUTK (it answers discovery and
 *                      nothing after, so no LAN search starts). Kitchen is pinned to TUTK and must
 *                      stay there, reason override, through 5 failed automatic retries.
 *                      Then the pin is cleared and it must
 *                      stay on TUTK through one failed try and move to WebRTC, reason fallback, on
 *                      the 2nd; then its tile must decode frames from the fake KVS peer, route lan,
 *                      the tile badge must say Cloud and the Camera view's Details the path and why
 *   --break-signaling  with --paths: the fake KVS peer takes the websocket and never answers, so the
 *                      fallen-back camera cannot play
 *   --shots <dir>      with --paths: PNGs of the Camera view's Details and Kitchen's tile (badge
 *                      showing) on the WebRTC path, in the default theme, light and dark
 *
 * Never shows a window: CAM_UI_HEADLESS=1 (offscreen), and on Linux no
 * DISPLAY or WAYLAND_DISPLAY and `--ozone-platform=headless`, as in
 * scripts/ui-shot.mjs. Never a real camera or a real Wyze host: demo mode,
 * or the fake Wyze with its cameras played as demo clips.
 *
 * Exits 0 when frames were decoded and streamd exited after the app (and,
 * with --fake, sign-in and sign-out did what they should); 1 otherwise,
 * with the reason on stderr.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isFakeOrigin } from "./cam-ui-dev.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FRAMES = 10;
const STREAMD = process.platform === "win32" ? "cam-ui-streamd.exe" : "cam-ui-streamd";

function log(msg) {
  process.stdout.write(`[e2e-smoke] ${msg}\n`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const opts = { root: repo, timeout: 15_000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--build") opts.build = true;
    else if (arg === "--no-build") opts.noBuild = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--fake") opts.fake = true;
    else if (arg === "--break-signin") opts.breakSignin = true;
    else if (arg === "--camera") opts.camera = true;
    else if (arg === "--break-control") opts.breakControl = true;
    else if (arg === "--break-confirm") opts.breakConfirm = true;
    else if (arg === "--break-snapshot") opts.breakSnapshot = true;
    else if (arg === "--events") opts.events = true;
    else if (arg === "--break-list") opts.breakList = true;
    else if (arg === "--break-player") opts.breakPlayer = true;
    else if (arg === "--break-save") opts.breakSave = true;
    else if (arg === "--paths") opts.paths = true;
    else if (arg === "--break-signaling") opts.breakSignaling = true;
    else if (arg === "--shots") opts.shots = resolve(argv[++i]);
    else if (arg === "--help") opts.help = true;
    else if (arg === "--root") opts.root = resolve(argv[++i]);
    else if (arg === "--timeout") opts.timeout = Number(argv[++i]);
    else throw new Error(`Unknown option ${arg}`);
  }
  if (!Number.isFinite(opts.timeout) || !(opts.timeout > 0)) throw new Error("--timeout must be a positive number of ms");
  if (opts.breakSignin && !opts.fake) throw new Error("--break-signin needs --fake");
  if (opts.camera && !opts.fake) throw new Error("--camera needs --fake");
  if ((opts.breakControl || opts.breakConfirm || opts.breakSnapshot) && !opts.camera) throw new Error("--break-control, --break-confirm and --break-snapshot need --camera");
  if (opts.events && (!opts.fake || opts.camera)) throw new Error("--events needs --fake, and runs without --camera");
  if ((opts.breakList || opts.breakPlayer || opts.breakSave) && !opts.events) throw new Error("--break-list, --break-player and --break-save need --events");
  if (opts.paths && (!opts.fake || opts.camera || opts.events)) throw new Error("--paths needs --fake, and runs without --camera and --events");
  if ((opts.breakSignaling || opts.shots) && !opts.paths) throw new Error("--break-signaling and --shots need --paths");
  return opts;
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

/** out/ (electron-vite) and resources/bin/cam-ui-streamd (go), for this repo only. */
async function ensureBuild({ force, skip }) {
  const main = join(repo, "out/main/index.js");
  const bin = join(repo, "resources/bin", STREAMD);
  if (skip) return;
  const sources = [join(repo, "src"), join(repo, "electron.vite.config.ts"), join(repo, "package.json")];
  if (force || !existsSync(main) || statSync(main).mtimeMs < newestMtime(sources)) {
    log("building out/...");
    const { build } = await import("electron-vite");
    await build({ root: repo, logLevel: "warn" });
  }
  if (force || !existsSync(bin) || statSync(bin).mtimeMs < newestMtime([join(repo, "streamd")])) {
    log("building streamd...");
    const res = spawnSync(process.execPath, [join(repo, "scripts/streamd.mjs"), "build"], { stdio: "inherit" });
    if (res.status !== 0) throw new Error("pnpm streamd failed");
  }
}

// ---------------------------------------------------------------------------
// DevTools protocol (as scripts/ui-shot.mjs)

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
    } else if (msg.method) for (const l of listeners) l(msg);
  });
  ws.addEventListener("close", () => {
    for (const { reject } of pending.values()) reject(new Error("DevTools connection closed"));
    pending.clear();
  });
  const open = new Promise((done, reject) => {
    ws.addEventListener("open", () => done());
    ws.addEventListener("error", () => reject(new Error("DevTools connection failed")));
  });
  return {
    open,
    on: (l) => listeners.push(l),
    send: (method, params = {}, ms = 30_000) =>
      new Promise((done, reject) => {
        const id = next++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} timed out after ${ms / 1000}s`));
        }, ms);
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

async function evaluate(session, expression, ms = 30_000) {
  const { result, exceptionDetails } = await session.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, ms);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

async function waitForApp(session) {
  const deadline = Date.now() + 20_000;
  let state = null;
  while (Date.now() < deadline) {
    state = await evaluate(
      session,
      `({ ready: document.readyState, rendered: (document.getElementById("root")?.childElementCount ?? 0) > 0, bridge: typeof window.cam?.execute === "function" })`,
    ).catch(() => null);
    if (state?.ready === "complete" && state.rendered && state.bridge) return;
    await sleep(100);
  }
  throw new Error(`The app did not render: ${JSON.stringify(state)}`);
}

// ---------------------------------------------------------------------------
// App

/**
 * Demo mode, or live mode against the fake Wyze at `fakeOrigin` (as `pnpm dev:fake`).
 * A live run never starts without the fake's loopback origin.
 */
function childEnv(userData, xdg, fakeOrigin = null) {
  if (fakeOrigin !== null && !isFakeOrigin(fakeOrigin)) throw new Error("refusing a live run: the origin is not the fake Wyze's loopback origin (http://127.0.0.1:<port>)");
  const env = { ...process.env, CAM_UI_HEADLESS: "1", CAM_UI_USER_DATA_DIR: userData, XDG_CONFIG_HOME: xdg };
  if (fakeOrigin) env.CAM_UI_FAKE_ORIGIN = fakeOrigin;
  else env.CAM_UI_DEMO = "1";
  for (const k of ["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", ...(fakeOrigin ? ["CAM_UI_DEMO"] : ["CAM_UI_FAKE_ORIGIN"])]) delete env[k];
  if (process.platform === "linux") {
    delete env.DISPLAY;
    delete env.WAYLAND_DISPLAY;
  }
  return env;
}

function launch(root, userData, env, demo = true, extra = []) {
  const electron = createRequire(import.meta.url)("electron");
  // DevTools on a random port; the app prints the endpoint it picked.
  const args = [join(root, "out/main/index.js"), `--user-data-dir=${userData}`, "--remote-debugging-port=0", ...(demo ? ["--demo"] : [])];
  if (process.platform === "linux") args.push("--ozone-platform=headless", "--ozone-override-screen-size=3840,2160", "--disable-gpu");
  // Video plays without a click in this run only (the app itself never needs autoplay with sound).
  args.push("--autoplay-policy=no-user-gesture-required", ...extra);
  if (demo) args.push("--use-fake-device-for-media-stream");
  const child = spawn(electron, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const exited = new Promise((done) => child.on("exit", (code, signal) => done({ code, signal })));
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
    void exited.then(({ code, signal }) => reject(new Error(`App exited early (${signal ?? code})\n${output}`)));
  });
  return { child, endpoint, exited, output: () => output };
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

/** Every process below `pid` named cam-ui-streamd (ps works on Linux and macOS). */
function streamdPids(pid) {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,comm="], { encoding: "utf8" })
    .split("\n")
    .map((l) => l.trim().split(/\s+/, 3))
    .filter((r) => r.length === 3)
    .map(([p, pp, comm]) => ({ pid: Number(p), ppid: Number(pp), comm }));
  const below = new Set([pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of rows) if (below.has(r.ppid) && !below.has(r.pid)) (below.add(r.pid), (grew = true));
  }
  return rows.filter((r) => r.pid !== pid && below.has(r.pid) && r.comm.startsWith("cam-ui-streamd")).map((r) => r.pid);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// The checks, run in the page

/**
 * Waits up to 10s for a wall tile's player to connect, then up to `timeout`
 * for a tile `<video>` to decode `want` frames. Resolves with what it saw.
 */
const PAGE_CHECK = String.raw`async ({ want, timeout }) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const videos = () => [...document.querySelectorAll("video[data-camera-video]")];
  const decoded = (v) => v.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
  const live = () => document.querySelectorAll('[data-rtc="live"]').length;
  const hasPeer = () => !!document.querySelector('[data-rtc="waiting"], [data-rtc="live"]');
  for (let t = Date.now() + 10000; !hasPeer() && Date.now() < t; ) await sleep(100);
  const connected = hasPeer();
  // The frame wait starts once a player is connected (or gave up), so slow signaling cannot eat it.
  const deadline = Date.now() + timeout;
  let frames = 0;
  while (Date.now() < deadline) {
    frames = Math.max(0, ...videos().map(decoded));
    if (frames >= want) break;
    await sleep(200);
  }
  return { videos: videos().length, connected, live: live(), frames, width: Math.max(0, ...videos().map((v) => v.videoWidth)) };
}`;

// ---------------------------------------------------------------------------
// Live mode against the fake Wyze (--fake)

/** The fake's account that asks for a code (test/fake-wyze/README.md). */
const FAKE_EMAIL = "totp@example.com";

/** Polls `expression` in the page until it is truthy; throws `what` after `ms`. */
async function waitFor(session, expression, what, ms = 15_000) {
  const deadline = Date.now() + ms;
  let last = null;
  while (Date.now() < deadline) {
    last = await evaluate(session, expression).catch(() => null);
    if (last) return last;
    await sleep(100);
  }
  // A problem the dialog shows says more than the timeout.
  const alert = await evaluate(session, `document.querySelector('[role="alert"]')?.textContent ?? null`).catch(() => null);
  throw new Error(`${what}${alert ? `: the page says "${alert}"` : ` (not within ${ms / 1000}s)`}`);
}

/** Clicks the first button whose text is exactly `text`, under `scope` (a selector). */
async function clickButton(session, text, scope = "body") {
  const expr = `(() => {
    const b = [...(document.querySelector(${JSON.stringify(scope)})?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === ${JSON.stringify(text)} && !b.disabled);
    if (!b) return false;
    b.click();
    return true;
  })()`;
  await waitFor(session, expr, `no enabled "${text}" button`, 10_000);
}

/** Focuses `selector` and types `text` the way a keyboard does (one input event per character). */
async function typeInto(session, selector, text) {
  await waitFor(session, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el?.focus(); return !!el && document.activeElement === el; })()`, `no ${selector} to type into`, 10_000);
  for (const ch of text) await session.send("Input.insertText", { text: ch });
}

const DIALOG = '[data-slot="signin-dialog"]';
const step = (name) => `document.querySelector('${DIALOG}')?.getAttribute("data-step") === ${JSON.stringify(name)}`;

/**
 * Sign in from Settings, Camera accounts: account, API key, the code, then
 * Cameras found and Open the wall. Resolves with the cameras found.
 */
async function signIn(session, account) {
  await evaluate(session, `location.hash = "#/settings/account"`);
  await waitFor(session, `!!document.querySelector('#settings-account [data-brand][data-signed-in="false"]')`, "Camera accounts shows no brand to sign in to");
  await clickButton(session, "Sign in…", "#settings-account");
  await waitFor(session, step("form-0"), "the sign-in dialog did not open");
  await typeInto(session, `${DIALOG} input[name="email"]`, account.email);
  await typeInto(session, `${DIALOG} input[name="password"]`, account.password);
  await clickButton(session, "Continue", DIALOG);
  await waitFor(session, step("form-1"), "the API key step did not show");
  await typeInto(session, `${DIALOG} input[name="keyId"]`, account.keyId);
  await typeInto(session, `${DIALOG} input[name="apiKey"]`, account.apiKey);
  await clickButton(session, "Sign in", DIALOG);
  await waitFor(session, step("code"), "sign-in did not ask for a code");
  // The sixth digit submits; each digit moves the caret to the next box.
  await typeInto(session, `${DIALOG} input[aria-label="Digit 1"]`, account.code);
  await waitFor(session, step("cameras"), "the code was not accepted");
  const found = await waitFor(
    session,
    `(() => { const n = document.querySelectorAll('${DIALOG} [data-slot="found-cameras"] li').length; return n > 0 && !document.querySelector('${DIALOG} [role="alert"]') ? n : 0; })()`,
    "Cameras found listed no camera",
  ).catch(async (err) => {
    const shown = await evaluate(session, `document.querySelector('${DIALOG}')?.textContent ?? null`).catch(() => null);
    throw new Error(`${err instanceof Error ? err.message : err} (the dialog shows ${JSON.stringify(shown)})`);
  });
  await clickButton(session, "Open the wall", DIALOG);
  await waitFor(session, `!document.querySelector('${DIALOG}') && (location.hash === "" || location.hash === "#/")`, "Open the wall did not open the wall");
  return found;
}

/** Sign out… on the brand's row, confirmed; then wait until the row says signed out, or the page says it failed. */
async function signOut(session) {
  await evaluate(session, `location.hash = "#/settings/account"`);
  await waitFor(session, `!!document.querySelector('#settings-account [data-brand][data-signed-in="true"]')`, "Camera accounts does not show the account signed in");
  await clickButton(session, "Sign out…", "#settings-account");
  await clickButton(session, "Sign out", '[data-slot="dialog-popup"]');
  const outcome = await waitFor(
    session,
    `document.querySelector('#settings-account [data-brand][data-signed-in="false"]') ? "signed out" : ([...document.querySelectorAll('[data-slot="toast"]')].map((t) => t.textContent).find((t) => t.startsWith("Couldn't sign out")) ?? null)`,
    "Sign out did not sign out",
  ).catch(async (err) => {
    // What the page shows then: the account row and any dialog still open.
    const shown = await evaluate(session, `({ row: document.querySelector('#settings-account [data-brand]')?.textContent ?? null, dialog: document.querySelector('[data-slot="dialog-popup"]')?.textContent ?? null, hash: location.hash })`).catch(() => null);
    throw new Error(`${err instanceof Error ? err.message : err} (${JSON.stringify(shown)})`);
  });
  if (outcome !== "signed out") throw new Error(`the page says "${outcome}"`);
}

/** The brand sections in session.json, by name with their ciphertext: null when there is no file. A file that cannot be read or parsed fails the run. */
function sessionFile(userData) {
  let raw;
  try {
    raw = readFileSync(join(userData, "session.json"), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  return JSON.parse(raw).brands ?? {};
}

/** The brand section names in session.json: null when there is no file. */
function sessionSections(userData) {
  const brands = sessionFile(userData);
  return brands === null ? null : Object.keys(brands);
}

/**
 * The longest base64 ciphertext of a section that holds only the camera id
 * key (`{"idKey":"<64 hex>"}`, 75 bytes; with safeStorage's prefix and
 * padding 112 characters). Sign-out keeps that key so camera ids stay the
 * same (docs/architecture/security.md); a section with a token, a key or
 * a camera's connection details is far longer.
 */
const ID_KEY_ONLY = 128;

/** After sign-out: sections that hold more than the id key, and those that hold only it. */
function signedOutSections(userData) {
  const brands = sessionFile(userData);
  if (brands === null) return { left: null, kept: [] };
  const entries = Object.entries(brands);
  return {
    left: entries.filter(([, v]) => typeof v !== "string" || v.length > ID_KEY_ONLY).map(([k]) => k),
    kept: entries.filter(([, v]) => typeof v === "string" && v.length <= ID_KEY_ONLY).map(([k]) => k),
  };
}

/**
 * A copy of the app whose stream server is a wrapper that copies its stderr
 * (JSON log lines; never a key or source) to `log`, so the run can read
 * streamd's own camera count. `stream.status` cannot show it: it hides
 * cameras the account no longer lists. Without a binary in `root` the copy
 * has none either. test/ is linked for the demo clips.
 */
function stageWithStreamdLog(root, dir, log) {
  const staged = join(dir, "app");
  mkdirSync(join(staged, "resources/bin"), { recursive: true });
  // A real copy: Electron resolves the main script's real path, and main finds resources/ from it.
  cpSync(join(root, "out"), join(staged, "out"), { recursive: true });
  cpSync(join(root, "package.json"), join(staged, "package.json"));
  symlinkSync(join(repo, "node_modules"), join(staged, "node_modules"), "dir");
  symlinkSync(join(repo, "test"), join(staged, "test"), "dir");
  const real = join(root, "resources/bin", STREAMD);
  if (existsSync(real)) {
    const bin = join(staged, "resources/bin", STREAMD);
    const q = (p) => `'${p.replaceAll("'", "'\\''")}'`;
    writeFileSync(bin, `#!/bin/bash\nexec ${q(real)} "$@" 2> >(tee -a ${q(log)} >&2)\n`);
    chmodSync(bin, 0o755);
  }
  return staged;
}

/** The camera count in streamd's last `cameras` log line, or null before it sent one. */
function streamdCameraCount(log) {
  let count = null;
  for (const line of (existsSync(log) ? readFileSync(log, "utf8") : "").split("\n")) {
    try {
      const e = JSON.parse(line);
      // streamd always writes the count (0 included); anything else is not a count.
      if (e.event === "cameras") count = Number.isInteger(e.count) && e.count >= 0 ? e.count : NaN;
    } catch {}
  }
  return count;
}

/** Runs a command through the app's own bridge, as the UI does. */
const pageCommand = (session, id, params = {}, ms = 30_000) => evaluate(session, `window.cam.execute(${JSON.stringify(id)}, ${JSON.stringify(params)})`, ms);

/**
 * The --fake checks between start and quit. Fills `result` and returns the
 * problems found; frames are checked by the caller as in demo mode.
 */
async function fakeChecks(session, { userData, account, timeout, result, streamdLog, camera, events, paths }) {
  const problems = [];
  if (events) await seenADayAgo(session);
  try {
    result.found = await signIn(session, account);
    result.signedIn = true;
    log(`signed in as ${account.email}: ${result.found} camera(s) found`);
  } catch (err) {
    problems.push(`sign-in failed: ${err instanceof Error ? err.message : err}`);
    return problems;
  }
  const status = await pageCommand(session, "auth.status");
  const brand = status.ok ? status.result.brands.find((b) => b.signedIn) ?? null : null;
  result.storage = brand?.storage ?? null;
  result.brand = brand?.brand ?? null;
  const seen = await evaluate(session, `(${PAGE_CHECK})(${JSON.stringify({ want: FRAMES, timeout })})`);
  Object.assign(result, seen);
  log(`frames: ${JSON.stringify(seen)}`);
  result.sectionsSignedIn = sessionSections(userData);
  log(`storage: ${result.storage}; session.json sections while signed in: ${JSON.stringify(result.sectionsSignedIn)}`);
  if (result.storage === "keychain" && !result.sectionsSignedIn?.includes(result.brand)) problems.push(`signed in with a keychain, but session.json has no ${result.brand} section`);
  if (result.storage === "memory" && result.sectionsSignedIn !== null) problems.push("signed in without a keychain, but session.json was written");
  result.streamdSignedIn = streamdPids(result.appPid);
  result.streamdCamerasSignedIn = streamdCameraCount(streamdLog);
  if (camera) problems.push(...(await cameraChecks(session, { ...camera, result })));
  if (events) problems.push(...(await eventsChecks(session, { ...events, result })));
  if (paths) problems.push(...(await pathsChecks(session, { ...paths, streamdLog, result })));

  try {
    await signOut(session);
    result.signedOut = true;
  } catch (err) {
    problems.push(`sign-out failed: ${err instanceof Error ? err.message : err}`);
    return problems;
  }
  // The last account signed out: the stream server process exits.
  const signedIn = result.streamdSignedIn ?? [];
  const deadline = Date.now() + 10_000;
  while (signedIn.some(alive) && Date.now() < deadline) await sleep(200);
  result.streamdExitedOnSignOut = signedIn.length > 0 && !signedIn.some(alive);
  await evaluate(session, `location.hash = "#/"`);
  await sleep(1_000);
  result.videosAfterSignOut = await evaluate(session, `document.querySelectorAll("video[data-camera-video]").length`);
  // The signed-out wall starts no new one.
  result.streamdAfterSignOut = streamdPids(result.appPid);
  // Only the camera id key may stay (as a section that small); sign-in secrets may not.
  const out = signedOutSections(userData);
  result.sectionsSignedOut = out.left;
  result.idKeyKeptSignedOut = out.kept;
  log(`streamd cameras: ${result.streamdCamerasSignedIn} while signed in`);
  log(`after sign-out: streamd ${result.streamdExitedOnSignOut ? "exited" : "still running"}, running now: ${result.streamdAfterSignOut.join(", ") || "none"}, ${result.videosAfterSignOut} tile video(s), session.json sections with secrets ${JSON.stringify(result.sectionsSignedOut)}, with only the id key ${JSON.stringify(result.idKeyKeptSignedOut)}`);
  if (!(result.streamdCamerasSignedIn > 0)) problems.push(`streamd held ${result.streamdCamerasSignedIn} camera(s) while signed in`);
  if (!result.streamdExitedOnSignOut) problems.push("the stream server was still running 10s after the last sign-out");
  if (result.streamdAfterSignOut.length) problems.push(`a stream server is running after sign-out (${result.streamdAfterSignOut.join(", ")})`);
  if (result.videosAfterSignOut !== 0) problems.push(`the wall still has ${result.videosAfterSignOut} camera <video> after sign-out`);
  if (result.sectionsSignedOut?.includes(result.brand)) problems.push(`session.json still has ${result.brand} secrets (more than the camera id key) after sign-out`);
  return problems;
}

// ---------------------------------------------------------------------------
// The Camera view on the fake (--camera)

/** The fake camera the Camera view checks change: wyze-sdk's Cam v2 (restart), motion detection off in the fixtures. */
const CONTROL_CAMERA = "Den";
/**
 * How long a step that calls Wyze may take on the fake. Sign-in, the wall,
 * the Camera view and the writes spend the client's budget (about 30
 * requests a minute, src/core/brands/wyze/limiter.ts) in a few seconds, so
 * one step waits for it: the restart, or the tile's redial after it.
 */
const WYZE_WAIT_MS = 75_000;

/** The toasts on screen: kind, title and detail. */
const TOASTS = `[...document.querySelectorAll('[data-slot="toast"]')].map((t) => ({ kind: t.getAttribute("data-kind"), title: t.querySelector(".font-medium")?.textContent ?? "", detail: t.querySelector(".text-muted-foreground")?.textContent ?? "" }))`;

/** Waits for a toast whose title is `title`; resolves with it, or null after `ms`. */
async function toastTitled(session, title, ms = 10_000) {
  return waitFor(session, `(${TOASTS}).find((t) => t.title === ${JSON.stringify(title)}) ?? null`, `no "${title}" toast`, ms).catch(() => null);
}

/** Polls `test` (in this process) until truthy, or false after `ms`. */
async function until(test, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (test()) return true;
    await sleep(100);
  }
  return !!test();
}

/** Opens a camera from the wall the way a person does (double-click its tile) and waits for the Camera view to play it. */
async function openFromWall(session, id) {
  await evaluate(session, `location.hash = "#/"`);
  const tile = `[data-camera=${JSON.stringify(id)}][role="button"]`;
  await waitFor(session, `(() => { const t = document.querySelector(${JSON.stringify(tile)}); if (!t) return false; t.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); return true; })()`, "the wall has no tile to open");
  await waitFor(session, `location.hash === ${JSON.stringify(`#/camera/${encodeURIComponent(id)}`)} && !!document.querySelector('[data-slot="camera-panel"]')`, "double-clicking the tile did not open the Camera view", WYZE_WAIT_MS);
  await waitFor(session, `document.querySelector('[data-slot="camera-video-column"] [data-camera=${JSON.stringify(id)}]')?.getAttribute("data-rtc") === "live"`, "the Camera view did not play the camera", WYZE_WAIT_MS);
}

/** The largest decoded frame count of the camera's `<video>` on the page. */
const framesOf = (id) => `Math.max(0, ...[...document.querySelectorAll('[data-camera=${JSON.stringify(id)}] video[data-camera-video]')].map((v) => v.getVideoPlaybackQuality?.().totalVideoFrames ?? 0))`;

/**
 * Sign-in done: opens a camera from the wall, changes a control and checks
 * the fake's property, takes a snapshot into `snapshotDir`, restarts it
 * through the confirm and checks the fake took it and the tile plays again,
 * then pans the fake's Pan camera with the D-pad. Each part is checked on
 * its own, so one broken part does not hide another.
 */
async function cameraChecks(session, { fake, PATHS, FAKE_CODES, snapshotDir, breaks, result }) {
  const problems = [];
  const out = (result.camera = {});
  const list = await pageCommand(session, "camera.list");
  if (!list.ok) return [`camera.list failed: ${list.error.message}`];
  const cam = list.result.find((c) => c.name === CONTROL_CAMERA);
  if (!cam) return [`the fake account has no ${CONTROL_CAMERA}`];
  const mac = fake.devicesOf(FAKE_EMAIL).find((d) => d.nickname === CONTROL_CAMERA)?.mac;
  const motion = () => fake.propertiesOf(mac);

  try {
    await openFromWall(session, cam.id);
    out.opened = true;
  } catch (err) {
    return [`opening ${CONTROL_CAMERA} from the wall failed: ${err instanceof Error ? err.message : err}`];
  }
  const byPath = {};
  for (const r of fake.requests) byPath[r.path] = (byPath[r.path] ?? 0) + 1;
  log(`opened ${CONTROL_CAMERA} from the wall; Wyze requests so far: ${fake.requests.length} ${JSON.stringify(byPath)}`);

  // A control: motion detection, off in the fixtures. On is a plain write (no confirm).
  // Night vision has no Wyze cloud route (src/core/brands/wyze/properties.ts), so no fake camera shows it.
  const before = { P1047: motion().P1047, P1001: motion().P1001 };
  if (breaks.control) fake.refuseNext({ code: FAKE_CODES.param, path: PATHS.setProperty, times: 1_000 });
  const clicked = await waitFor(
    session,
    `(() => {
      const label = [...document.querySelectorAll('[data-slot="camera-controls"] span[id]')].find((s) => s.textContent.trim() === "Motion detection");
      const sw = label && document.querySelector('[aria-labelledby="' + label.id + '"]');
      if (!sw || sw.getAttribute("aria-disabled") === "true" || sw.hasAttribute("data-disabled")) return null;
      const was = sw.getAttribute("aria-checked");
      sw.click();
      return was;
    })()`,
    "no Motion detection switch",
  ).catch((err) => (problems.push(`control: ${err.message}`), null));
  if (clicked !== null) {
    // Until the fake has both ids set, or the page says the write failed.
    const failure = `Could not change motion detection on ${CONTROL_CAMERA}`;
    let set = false;
    for (let t = Date.now() + WYZE_WAIT_MS; Date.now() < t; await sleep(200)) {
      if ((set = motion().P1047 === "1" && motion().P1001 === "1")) break;
      if (await evaluate(session, `(${TOASTS}).some((t) => t.title === ${JSON.stringify(failure)})`)) break;
    }
    const shown = await waitFor(
      session,
      `(() => { const label = [...document.querySelectorAll('[data-slot="camera-controls"] span[id]')].find((s) => s.textContent.trim() === "Motion detection"); return document.querySelector('[aria-labelledby="' + label?.id + '"]')?.getAttribute("aria-checked") === "true"; })()`,
      "",
      5_000,
    ).catch(() => false);
    const failed = await evaluate(session, `(${TOASTS}).find((t) => t.kind === "error") ?? null`);
    out.control = { was: clicked, before, after: { P1047: motion().P1047, P1001: motion().P1001 }, shownOn: shown };
    log(`motion detection on ${CONTROL_CAMERA}: switch was ${clicked}, fake ${JSON.stringify(before)} -> ${JSON.stringify(out.control.after)}, switch on: ${shown}`);
    if (clicked !== "false") problems.push(`control: motion detection on ${CONTROL_CAMERA} was not off to begin with (${clicked})`);
    else if (!set) problems.push(`control: the fake's motion detection on ${CONTROL_CAMERA} did not change (${JSON.stringify(out.control.after)})${failed ? `; the page says "${failed.title}: ${failed.detail}"` : ""}`);
    else if (!shown) problems.push("control: the Motion detection switch did not show on after the write");
  }

  // Snapshot, from the Camera view's control bar, into the run's temp folder. A live frame needs Den
  // playing (src/main/snapshot.ts grabScript); the fake's cloud thumbnail is unreachable on purpose.
  const playWait = Date.now();
  await waitFor(
    session,
    `[...document.querySelectorAll("video[data-camera-video]")].some((v) => v.dataset.cameraVideo === ${JSON.stringify(cam.id)} && v.srcObject && !v.paused && v.readyState >= 2 && v.videoWidth > 0)`,
    `${CONTROL_CAMERA} is not playing in the Camera view`,
    30_000,
  ).then(
    () => log(`${CONTROL_CAMERA} playing in the Camera view after ${Date.now() - playWait} ms`),
    (err) => problems.push(`snapshot: ${err.message}`),
  );
  await clickButton(session, "Snapshot", '[data-slot="camera-video-column"]').catch((err) => problems.push(`snapshot: ${err.message}`));
  const saved = await waitFor(session, `(${TOASTS}).find((t) => t.title === "Saved snapshot" || t.title === ${JSON.stringify(`Couldn't take a snapshot of ${CONTROL_CAMERA}`)}) ?? null`, "", WYZE_WAIT_MS).catch(() => null);
  const files = existsSync(snapshotDir) && statSync(snapshotDir).isDirectory() ? readdirSync(snapshotDir) : [];
  const head = files.length === 1 ? readFileSync(join(snapshotDir, files[0])).subarray(0, 4) : Buffer.alloc(0);
  const picture = head.length === 4 && ((head[0] === 0x89 && head.toString("latin1", 1, 4) === "PNG") || (head[0] === 0xff && head[1] === 0xd8));
  out.snapshot = { toast: saved, files: files.length, picture, inFolder: files.length === 1 && saved?.detail === join(snapshotDir, files[0]) };
  log(`snapshot: ${JSON.stringify(out.snapshot)}`);
  if (saved?.title !== "Saved snapshot") problems.push(`snapshot: no snapshot was saved${saved ? `; the page says "${saved.title}: ${saved.detail}"` : ""}`);
  else if (!picture || !out.snapshot.inFolder) problems.push(`snapshot: the snapshot folder holds ${files.length} file(s), not one picture where the toast says`);

  // Restart, through the confirm.
  const restarts = () => (fake.actions[mac] ?? []).filter((k) => k === "restart").length;
  out.restart = {};
  try {
    await clickButton(session, "Restart camera…", '[data-slot="camera-actions"]');
    const title = await waitFor(session, `document.querySelector('[data-slot="dialog-popup"] [data-slot="dialog-title"]')?.textContent ?? null`, "Restart camera… did not ask to confirm", WYZE_WAIT_MS);
    out.restart.confirmTitle = title;
    // Nothing reaches the camera while the confirm is open.
    await sleep(500);
    out.restart.beforeConfirm = restarts();
    if (out.restart.beforeConfirm) problems.push("restart: the camera restarted before the confirm was answered");
    await clickButton(session, breaks.confirm ? "Cancel" : "Restart camera", '[data-slot="dialog-popup"]');
    out.restart.took = await until(() => restarts() > 0, breaks.confirm ? 10_000 : WYZE_WAIT_MS);
    if (!out.restart.took) problems.push(`restart: the fake never took a restart for ${CONTROL_CAMERA}`);
  } catch (err) {
    problems.push(`restart: ${err instanceof Error ? err.message : err}`);
  }
  log(`restart: ${JSON.stringify(out.restart)}`);

  // The tile comes back: on the wall, playing and decoding new frames. Its redial reads the camera list,
  // which can wait for the client's budget as the writes do.
  await evaluate(session, `location.hash = "#/"`);
  try {
    await waitFor(session, `document.querySelector('[data-camera=${JSON.stringify(cam.id)}][role="button"]')?.getAttribute("data-rtc") === "live"`, `${CONTROL_CAMERA}'s tile did not play again`, WYZE_WAIT_MS);
    const first = await evaluate(session, framesOf(cam.id));
    await waitFor(session, `${framesOf(cam.id)} > ${first}`, `${CONTROL_CAMERA}'s tile decoded no new frame`, 10_000);
    out.tileBack = true;
  } catch (err) {
    out.tileBack = false;
    const tile = await evaluate(session, `(() => { const t = document.querySelector('[data-camera=${JSON.stringify(cam.id)}][role="button"]'); return t ? { rtc: t.getAttribute("data-rtc"), text: t.textContent } : { hash: location.hash }; })()`).catch(() => null);
    problems.push(`restart: ${err instanceof Error ? err.message : err} (the tile: ${JSON.stringify(tile)})`);
  }

  // Pan: the D-pad on the fake's Pan camera.
  const pan = list.result.find((c) => c.capabilities.includes("ptz"));
  out.ptz = { camera: pan?.name ?? null };
  if (!pan) problems.push("pan: no fake camera can pan");
  else {
    try {
      await openFromWall(session, pan.id);
      // Press and hold Pan right as a person does: the arrow lights while held (the press reached usePtz's
      // repeater, which sends camera.ptz.move each step, src/renderer/src/features/camera/ptz.test.ts), then release.
      const RIGHT = `document.querySelector('[data-slot="ptz-dpad"] button[aria-label="Pan right"]')`;
      await waitFor(session, `(() => { const b = ${RIGHT}; if (!b || b.disabled) return false; b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, pointerId: 7 })); return true; })()`, "the Pan and tilt D-pad is missing or disabled");
      const held = await waitFor(session, `${RIGHT}?.hasAttribute("data-held") === true`, "Pan right did not light while held", 5_000).then(() => true, () => false);
      await sleep(700);
      await evaluate(session, `${RIGHT}.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 7 }))`);
      out.ptz.click = held ? "held" : null;
      if (!held) problems.push("pan: Pan right did not light while held");
      // The Pan camera's demo clip keeps ptz=true (src/main/streamd.ts fakeSource), so the stream server
      // moves its demo position: no failure toast, and a goto through the engine answers ok. A source
      // without ptz=true would answer 501 ("does not support that") to both.
      const failed = await toastTitled(session, `Could not move ${pan.displayName ?? pan.name}`, 3_000);
      out.ptz.answer = failed?.detail ?? null;
      if (failed) problems.push(`pan: Pan right failed: ${JSON.stringify(failed.detail)}`);
      const res = await pageCommand(session, "camera.ptz.goto", { camera: pan.id, pan: 30, tilt: 10 });
      out.ptz.goto = res.ok ? "ok" : res.error.code;
      if (!res.ok) problems.push(`pan: camera.ptz.goto answered ${res.error.code}: ${res.error.message}`);
    } catch (err) {
      problems.push(`pan: ${err instanceof Error ? err.message : err}`);
    }
  }
  log(`pan: ${JSON.stringify(out.ptz)}`);
  return problems;
}

// ---------------------------------------------------------------------------
// Events on the fake (--events)

/** The last-seen view state (src/renderer/src/lib/events.ts SEEN_STORAGE_KEY). */
const SEEN_KEY = "cam-ui:events-seen:v1";
/** The topbar's Events button: aria-label "Events", or "Events, N unseen". */
const EVENTS_BUTTON = `document.querySelector('header a[aria-label^="Events"]')`;
const ROWS = `[...document.querySelectorAll('[role="listbox"][aria-label="Events"] [data-testid="event-row"]')]`;
const PLAYER = `document.querySelector('video[data-testid="event-player"]')`;
/** The 24 bytes the fake served before M5.11: an MP4 `ftyp` box and nothing to decode (--break-player). */
const UNDECODABLE_MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31]);

/**
 * Before sign-in: the last visit to Events was a day ago, so the fake's
 * events (minutes to hours old) are unseen. A first run starts last seen at
 * now (lib/events.ts), which would show no count; this is the view state a
 * person who opened Events yesterday has. Reloads so the topbar reads it.
 */
async function seenADayAgo(session) {
  const at = new Date(Date.now() - 24 * 3_600_000).toISOString();
  await evaluate(session, `localStorage.setItem(${JSON.stringify(SEEN_KEY)}, ${JSON.stringify(JSON.stringify({ lastSeen: at }))}), location.reload()`);
  await sleep(500);
  await waitForApp(session);
}

/** Every row's event id, camera name (the aria-label's first part) and day group, with whether its time's day matches the group. */
const ROWS_SEEN = `${ROWS}.map((r) => {
  const group = r.closest('[role="group"]')?.getAttribute("aria-label") ?? null;
  const time = r.querySelector("[title]")?.getAttribute("title") ?? "";
  return { id: r.getAttribute("data-event-id"), name: r.getAttribute("aria-label")?.split(", ")[0] ?? "", group, inGroup: group !== null && time.startsWith(group + ", "), selected: r.getAttribute("aria-selected") === "true" };
})`;

/**
 * Signed in: the topbar counts unseen events; opening Events from it shows
 * the fake's events grouped by day and clears the count; the Camera filter
 * narrows to one camera; selecting an event plays its clip (decoded frames);
 * Save clip writes it into `snapshotDir`; Open camera, then a today strip
 * thumbnail, comes back to that event on Events. Each part is checked on
 * its own where it can be: list problems stop the rest (nothing to select).
 */
async function eventsChecks(session, { fake, PATHS, fx, snapshotDir, midnight, breaks, result }) {
  const problems = [];
  const out = (result.events = {});
  // A failing list retries inside the client for longer than one DevTools call waits.
  const eventList = await pageCommand(session, "event.list", { limit: 1000 }).catch((err) => ({ ok: false, error: { message: err.message } }));
  const cameraList = await pageCommand(session, "camera.list");
  const events = eventList.ok ? eventList.result : [];
  const cameras = cameraList.ok ? cameraList.result : [];
  out.listed = events.length;

  // The topbar's count, before Events opens.
  out.unseenBefore = await waitFor(session, `(() => { const m = /^Events, (\\d+) unseen$/.exec(${EVENTS_BUTTON}?.getAttribute("aria-label") ?? ""); return m ? Number(m[1]) : 0; })()`, "", eventList.ok ? WYZE_WAIT_MS : 5_000).catch(() => 0);
  log(`topbar: ${out.unseenBefore} unseen before Events; event.list ${eventList.ok ? `${events.length} event(s)` : `failed: ${eventList.error.message}`}`);
  if (!(out.unseenBefore > 0)) problems.push(`unseen: the topbar's Events button counts no unseen event (${JSON.stringify(await evaluate(session, `${EVENTS_BUTTON}?.getAttribute("aria-label") ?? null`))})`);

  // Open Events from the topbar: the list, grouped by day.
  try {
    await waitFor(session, `(() => { const b = ${EVENTS_BUTTON}; b?.click(); return !!b; })()`, "the topbar has no Events button");
    await waitFor(session, `location.hash.startsWith("#/events")`, "the Events button did not open Events");
    const rows = await waitFor(
      session,
      `(() => { const r = ${ROWS_SEEN}; if (r.length) return r; const err = [...document.querySelectorAll("main *")].find((e) => e.children.length === 0 && e.textContent.startsWith("Couldn't load events")); if (err) throw new Error(err.textContent); return null; })()`,
      "Events listed no event",
      WYZE_WAIT_MS,
    ).catch(async (err) => {
      const shown = await evaluate(session, `[...document.querySelectorAll("main *")].find((e) => e.children.length === 0 && e.textContent.startsWith("Couldn't load events"))?.textContent ?? null`).catch(() => null);
      throw new Error(shown ? `${err.message}; the page says "${shown}"` : err.message);
    });
    out.rows = rows.length;
    out.groups = [...new Set(rows.map((r) => r.group))];
    // Each row under its own day (its time's day), and that day is the one event.list's time gives around the app's midnight.
    const dayOf = new Map(events.map((e) => [e.id, Date.parse(e.at) >= midnight ? "Today" : "Yesterday"]));
    out.allInTheirDay = rows.every((r) => r.inGroup && r.group === dayOf.get(r.id));
    // Thumbnails load lazily: bring each row into view in turn, then count the decoded ones.
    // Every cam-media request reads the event from Wyze again, within the client's budget, so they can wait.
    const thumbs = `(() => { const imgs = ${ROWS}.map((r) => r.querySelector("img")); const next = imgs.find((i) => !i?.complete); if (next) { next.scrollIntoView({ block: "nearest" }); return null; } return imgs.filter((i) => i.naturalWidth > 0).length; })()`;
    out.thumbnails = await waitFor(session, thumbs, "", WYZE_WAIT_MS).catch(() => evaluate(session, `${ROWS}.filter((r) => r.querySelector("img")?.naturalWidth > 0).length`));
    log(`list: ${out.rows} row(s) of ${out.listed} in ${JSON.stringify(out.groups)}, every row under its day: ${out.allInTheirDay}, ${out.thumbnails} thumbnail(s) decoded`);
    if (out.rows !== out.listed) problems.push(`list: Events shows ${out.rows} row(s), event.list answers ${out.listed}`);
    if (!out.allInTheirDay) problems.push("list: a row is not under its own day");
    if (out.groups.join() !== "Today,Yesterday") problems.push(`list: the days are ${JSON.stringify(out.groups)}, not Today and Yesterday`);
    if (out.thumbnails !== out.rows) problems.push(`list: ${out.thumbnails} of ${out.rows} thumbnail(s) decoded`);
  } catch (err) {
    problems.push(`list: ${err instanceof Error ? err.message : err}`);
    return problems;
  }

  // Opening Events marked every event seen: the count is gone.
  out.unseenAfter = await waitFor(session, `${EVENTS_BUTTON}?.getAttribute("aria-label") === "Events" ? "cleared" : null`, "", 10_000)
    .then(() => 0)
    .catch(() => evaluate(session, `Number(/(\\d+) unseen/.exec(${EVENTS_BUTTON}?.getAttribute("aria-label") ?? "")?.[1] ?? -1)`));
  if (out.unseenAfter !== 0) problems.push(`unseen: the topbar still counts ${out.unseenAfter} unseen after opening Events (${JSON.stringify(await evaluate(session, `[...document.querySelectorAll("header a")].map((a) => a.getAttribute("aria-label"))`))})`);

  // Filter to one camera: the one with the most recent event that has a clip and is today, so the strip shows it too.
  const pick = events.find((e) => e.hasClip && Date.parse(e.at) >= midnight);
  const cam = cameras.find((c) => c.id === pick?.camera);
  if (!pick || !cam) return [...problems, "filter: the fake has no event with a clip today"];
  const camName = cam.displayName ?? cam.name;
  const ofCam = events.filter((e) => e.camera === cam.id);
  try {
    await waitFor(session, `(() => { const b = document.querySelector('button[aria-label="Camera"]'); b?.click(); return !!b; })()`, "no Camera filter");
    await waitFor(
      session,
      `(() => { const o = [...document.querySelectorAll('[role="listbox"][aria-label="Camera"] [role="option"]')].find((o) => o.textContent.startsWith(${JSON.stringify(camName)})); o?.click(); return !!o; })()`,
      `the Camera filter does not list ${camName}`,
    );
    await session.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await session.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    const rows = await waitFor(session, `(() => { const r = ${ROWS_SEEN}; return r.length === ${ofCam.length} && r.every((x) => x.name === ${JSON.stringify(camName)}) ? r : null; })()`, `the list did not narrow to ${camName}'s ${ofCam.length} event(s)`);
    out.filter = { camera: camName, rows: rows.length };
  } catch (err) {
    out.filter = { camera: camName, rows: await evaluate(session, `${ROWS}.length`).catch(() => null) };
    problems.push(`filter: ${err instanceof Error ? err.message : err}`);
  }
  log(`filter: ${JSON.stringify(out.filter)}`);

  // Select an event that is not the default selection (the oldest with a clip), and see its clip play.
  const chosen = [...ofCam].reverse().find((e) => e.hasClip) ?? pick;
  if (breaks.player) fx.FAKE_MEDIA.mp4 = UNDECODABLE_MP4;
  try {
    await waitFor(session, `(() => { const r = ${ROWS}.find((r) => r.getAttribute("data-event-id") === ${JSON.stringify(chosen.id)}); r?.click(); return r?.getAttribute("aria-selected") === "true"; })()`, "the event's row did not select");
    out.selected = true;
    const fallback = `document.querySelector('[data-testid="clip-error"]')`;
    await waitFor(session, `!!${PLAYER} || !!${fallback}`, "the player shows no clip");
    // Decoded frames, not just a loaded element: a picture size, frames counted and time moving.
    const seen = `(() => { const v = ${PLAYER}; if (${fallback}) return { error: "clip fallback" }; return v ? { src: decodeURIComponent(v.currentSrc).includes(${JSON.stringify(chosen.id)}), width: v.videoWidth, frames: v.getVideoPlaybackQuality?.().totalVideoFrames ?? 0, time: v.currentTime, error: v.error?.message ?? (v.error ? String(v.error.code) : null) } : null; })()`;
    const played = await waitFor(session, `(() => { const s = ${seen}; return s && (s.error || (s.width > 0 && s.frames >= 5 && s.time > 0.5)) ? s : null; })()`, "", WYZE_WAIT_MS).catch(() => evaluate(session, seen));
    // Still playing: time moves on between two looks.
    if (played && !played.error) {
      await sleep(300);
      played.later = (await evaluate(session, seen))?.time ?? null;
    }
    if (breaks.player) {
      const recovered = await waitFor(session, `!!${fallback} && document.querySelector('img[alt="Event thumbnail"]')?.naturalWidth > 0 && ${fallback}.textContent.includes("Retry clip")`, "", 5000).catch(() => false);
      if (!recovered) problems.push("fallback: missing preview or retry after clip failed");
    }
    out.player = played;
    if (!(played?.width > 0 && played.frames >= 5 && played.time > 0.5)) problems.push(`player: the clip decoded no frames (${JSON.stringify(played)})`);
    else if (!played.src) problems.push("player: the player is not playing the selected event's clip");
    else if (!(played.later > played.time)) problems.push(`player: the clip stopped at ${played.time}s`);
  } catch (err) {
    problems.push(`player: ${err instanceof Error ? err.message : err}`);
  }
  log(`player: ${JSON.stringify(out.player ?? null)}; Wyze event list requests so far: ${fake.count(PATHS.eventList)}`);

  // Save clip into the run's temp folder.
  try {
    await clickButton(session, "Save clip", "main");
    const saved = await waitFor(session, `(${TOASTS}).find((t) => t.title === "Saved clip" || t.title === "Couldn't save the clip") ?? null`, "", WYZE_WAIT_MS).catch(() => null);
    const files = existsSync(snapshotDir) && statSync(snapshotDir).isDirectory() ? readdirSync(snapshotDir).filter((f) => f.endsWith(".mp4")) : [];
    const file = files.length === 1 ? join(snapshotDir, files[0]) : null;
    const same = file ? Buffer.compare(readFileSync(file), Buffer.from(fx.FAKE_MEDIA.mp4)) === 0 : false;
    const mode = file ? (statSync(file).mode & 0o777).toString(8) : null;
    out.save = { toast: saved, files: files.length, sameBytes: same, mode, inFolder: !!file && saved?.detail === file };
    if (saved?.title !== "Saved clip") problems.push(`save: no clip was saved${saved ? `; the page says "${saved.title}: ${saved.detail}"` : ""}`);
    else if (!same || !out.save.inFolder) problems.push(`save: the folder holds ${files.length} MP4(s), not the clip where the toast says`);
    else if (process.platform !== "win32" && mode !== "600") problems.push(`save: the clip is mode ${mode}, not 600`);
  } catch (err) {
    problems.push(`save: ${err instanceof Error ? err.message : err}`);
  }
  log(`save: ${JSON.stringify(out.save ?? null)}`);

  // Open camera, then a today strip thumbnail back to its event.
  try {
    await waitFor(session, `(() => { const a = [...document.querySelectorAll("main a")].find((a) => a.textContent.trim() === "Open camera"); a?.click(); return !!a; })()`, "no Open camera link");
    await waitFor(session, `location.hash === ${JSON.stringify(`#/camera/${encodeURIComponent(cam.id)}`)}`, "Open camera did not open the Camera view");
    const thumb = await waitFor(session, `(() => { const t = document.querySelector('[data-slot="today-strip"] [data-slot="today-thumb"]'); if (!t) return null; const id = t.getAttribute("data-event-id"); t.click(); return id; })()`, `the today strip shows no thumbnail for ${camName}`, WYZE_WAIT_MS);
    await waitFor(session, `location.hash.startsWith("#/events?")`, "the thumbnail did not open Events");
    const hash = await evaluate(session, "location.hash");
    const back = await waitFor(session, `(() => { const r = ${ROWS_SEEN}; const s = r.find((x) => x.selected); return s?.id === ${JSON.stringify(thumb)} ? r : null; })()`, "Events did not select the thumbnail's event");
    out.today = { event: thumb === pick.id || ofCam.some((e) => e.id === thumb), hash: new URLSearchParams(hash.split("?")[1]).get("event") === thumb, onlyCamera: back.every((r) => r.name === camName) };
    if (!out.today.event) problems.push("today: the thumbnail's event is not one of the camera's");
    if (!out.today.hash || !out.today.onlyCamera) problems.push(`today: Events opened at ${hash}, not filtered to ${camName} at the event`);
  } catch (err) {
    problems.push(`today: ${err instanceof Error ? err.message : err}`);
  }
  log(`today strip: ${JSON.stringify(out.today ?? null)}`);
  return problems;
}

// ---------------------------------------------------------------------------
// Stream paths on the fake (--paths)

/** The fake's unreachable camera (test/fake-wyze/fixtures.ts UNREACHABLE_MAC): a Cam v3, which offers WebRTC. */
const PATHS_CAMERA = "Kitchen";
/** session.ts FALLBACK_AFTER, as docs/architecture/stream-server.md (Fallback) states it. */
const FALLBACK_AFTER = 2;
/** After a failure the engine has finished with, how long the run waits to see that the camera did not move. */
const SETTLE_MS = 2_500;
/** The view state key for the theme (src/renderer/src/lib/theme, as scripts/ui-shot.mjs sets it). */
const THEME_KEY = "cam-ui:theme:v1";

/** Builds streamd/cmd/fake-kvs into `dir` (never resources/bin: it is not shipped). */
function buildFakeKvs(dir) {
  const out = join(dir, process.platform === "win32" ? "fake-kvs.exe" : "fake-kvs");
  const res = spawnSync("go", ["build", "-o", out, "./cmd/fake-kvs"], { cwd: join(repo, "streamd"), stdio: "inherit", env: { ...process.env, CGO_ENABLED: "0" } });
  if (res.error || res.status !== 0) throw new Error("could not build the fake KVS peer (streamd/cmd/fake-kvs); is Go installed?");
  return out;
}

/** Starts the fake KVS peer; resolves with its loopback ws:// origin and process. It exits when its stdin closes. */
function startFakeKvs(bin, mode) {
  return new Promise((done, reject) => {
    const child = spawn(bin, ["--clips", join(repo, "test/fixtures/demo"), "--mode", mode], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`the fake KVS peer exited (${code}): ${err}`)));
    child.stdout.on("data", (d) => {
      out += d;
      if (!out.includes("\n")) return;
      try {
        const ready = JSON.parse(out.split("\n")[0]);
        if (ready.event === "ready" && /^ws:\/\/127\.0\.0\.1:\d+$/.test(ready.origin)) return done({ origin: ready.origin, child, log: () => err });
      } catch {}
      child.kill();
      reject(new Error("the fake KVS peer gave no loopback origin"));
    });
  });
}

/** One camera's stream status through the app's bridge, or null. */
async function streamOf(session, id) {
  const t0 = Date.now();
  const res = await pageCommand(session, "stream.status", { camera: id }, WYZE_WAIT_MS + 15_000);
  if (Date.now() - t0 > 5_000) log(`stream.status took ${Math.round((Date.now() - t0) / 1000)}s`);
  if (!res.ok) return null;
  return (Array.isArray(res.result) ? res.result : [res.result]).find((s) => s?.camera === id) ?? null;
}

/** The status fields the checks report. */
const brief = (s) => (s ? { state: s.state, path: s.path, reason: s.reason ?? null, route: s.route ?? null, error: s.lastError ? (s.lastError.cause ?? s.lastError.code) : null } : null);

/** On TUTK by the brand's choice or a pin; anything else (WebRTC, the fallback reason) is a move. */
const moved = (s) => !!s && (s.path !== "tutk" || s.reason === "fallback");

/**
 * Record each distinct TUTK failure across automatic redials. A move
 * counts only the failures seen before the new path was reported.
 */
function watchFailures(session, id) {
  const w = { seen: [], last: null, movedAt: null, stopped: false };
  w.done = (async () => {
    while (!w.stopped) {
      const s = await streamOf(session, id).catch(() => null);
      if (s) {
        w.last = s;
        const at = s.lastError?.at;
        if (moved(s)) w.movedAt ??= w.seen.length;
        else if (at && !w.seen.includes(at)) w.seen.push(at);
      }
      await sleep(150);
    }
  })();
  w.stop = () => ((w.stopped = true), w.done);
  return w;
}

/** The first timeout refreshes the address. Later attempts share that
 * check for a minute, so they can report a plain timeout. */
async function nextFailure(w, count, ms = WYZE_WAIT_MS) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (w.movedAt !== null) return true;
    const error = w.last?.lastError;
    if (w.seen.length > count && error?.at === w.seen.at(-1) &&
        (error.cause === "stale_ip" || (count > 0 && error.code === "timeout"))) return true;
    await sleep(100);
  }
  return false;
}

/**
 * Sign-in done: pins Kitchen (unreachable on TUTK) to TUTK and checks it
 * stays there through five failures; clears the pin and checks it
 * moves to WebRTC on exactly the FALLBACK_AFTER-th failure with reason
 * fallback; then that it plays from the fake KVS peer and the window shows
 * the path and why. Each part is checked on its own.
 */
async function pathsChecks(session, { fake, kvs, PATHS, shotsDir, streamdLog, result }) {
  const problems = [];
  const out = (result.paths = {});
  const list = await pageCommand(session, "camera.list", {}, WYZE_WAIT_MS + 15_000);
  if (!list.ok) return [`camera.list failed: ${list.error.message}`];
  const cam = list.result.find((c) => c.name === PATHS_CAMERA);
  if (!cam) return [`the fake account has no ${PATHS_CAMERA}`];
  out.offered = cam.path?.offered ?? [];
  if (!out.offered.includes("webrtc")) return [`${PATHS_CAMERA} does not offer webrtc (${JSON.stringify(out.offered)})`];
  if (!fake.unreachable) return ["the fake Wyze has no unreachable camera"];

  // The first dial after sign-in fails: the camera answers discovery and nothing after.
  const w = watchFailures(session, cam.id);
  try {
    const failed = await nextFailure(w, 0);
    out.first = { failed: failed && w.seen.length > 0, ...brief(w.last) };
    log(`${PATHS_CAMERA} first dial: ${JSON.stringify(out.first)}; discovery packets answered: ${fake.discoveries}`);
    if (!out.first.failed) return [`pinned: ${PATHS_CAMERA} never failed on TUTK (${JSON.stringify(brief(w.last))})`];

    // Pinned to TUTK: never moves, however often it fails. Pinning resets the count, so these are its own.
    const pin = await pageCommand(session, "stream.path.set", { camera: cam.id, path: "tutk" }, WYZE_WAIT_MS + 15_000);
    if (!pin.ok) return [`pinned: stream.path.set answered ${pin.error.code}: ${pin.error.message}`];
    const pinMark = w.seen.length;
    const pinned = (out.pinned = { failures: 0 });
    try {
      while (w.seen.length - pinMark < 5) {
        const count = w.seen.length;
        if (!(await nextFailure(w, count))) throw new Error(`no automatic redial: ${JSON.stringify(brief(w.last))}`);
        pinned.failures = w.seen.length - pinMark;
        if (w.movedAt !== null) throw new Error(`moved after ${pinned.failures} failure(s): ${JSON.stringify(brief(w.last))}`);
        if (w.last.reason !== "override") throw new Error(`reason ${JSON.stringify(w.last.reason)} while pinned, wanted "override"`);
      }
      await sleep(SETTLE_MS * 2);
      pinned.failures = w.seen.length - pinMark;
      Object.assign(pinned, brief(w.last));
      if (w.movedAt !== null) throw new Error(`moved after ${pinned.failures} failures: ${JSON.stringify(brief(w.last))}`);
    } catch (err) {
      problems.push(`pinned: ${err instanceof Error ? err.message : err}`);
    }
    log(`pinned to TUTK: ${JSON.stringify(pinned)}`);

    // Not pinned: stays on TUTK through FALLBACK_AFTER - 1 failures and moves on the next.
    const unpin = await pageCommand(session, "stream.path.set", { camera: cam.id, path: "auto" }, WYZE_WAIT_MS + 15_000);
    if (!unpin.ok) return [...problems, `fallback: stream.path.set auto answered ${unpin.error.code}: ${unpin.error.message}`];
    // A prepared fallback can complete between two renderer status polls.
    // Count actual failed dials from the staged worker's scrubbed log.
    const failedDials = () => readFileSync(streamdLog, "utf8").split("\n").slice(0, -1).filter(line => {
      const e = JSON.parse(line);
      return e.camera === cam.id && e.event === "stream_error" && e.code === "timeout";
    }).length;
    const mark = failedDials();
    const beforeSignaling = fake.count(PATHS.getStreams);
    const started = Date.now();
    const fb = (out.fallback = { failures: 0, movedAfter: null });
    // Leave the tile alone. The window must make every attempt itself.
    try {
      const deadline = Date.now() + WYZE_WAIT_MS;
      while (w.movedAt === null && Date.now() < deadline) {
        const failures = failedDials() - mark;
        if (failures > FALLBACK_AFTER) throw new Error("too many automatic LAN dials");
        if (failures === 1 && fake.count(PATHS.getStreams) > beforeSignaling && w.last?.reason === "model") fb.prepared = true;
        await sleep(100);
      }
      const s = await waitStatus(session, cam.id, (x) => x?.path === "webrtc", 30_000);
      fb.signalingRequests = fake.count(PATHS.getStreams) - beforeSignaling;
      fb.failures = failedDials() - mark;
      if (w.movedAt !== null) fb.movedAfter = fb.failures;
      Object.assign(fb, brief(s), { elapsedMs: Date.now() - started });
      if (!fb.prepared || fb.signalingRequests !== 1) throw new Error("expected one signaling request prepared during the first LAN failure");
      if (fb.movedAfter === null) throw new Error(`still on ${s?.path} after ${fb.failures} failures`);
      if (fb.movedAfter !== FALLBACK_AFTER) throw new Error(`moved to ${s?.path} after ${fb.movedAfter} failure(s), wanted ${FALLBACK_AFTER}`);
      if (s?.path !== "webrtc" || s.reason !== "fallback") throw new Error(`after the move: path ${s?.path}, reason ${JSON.stringify(s?.reason)}, wanted webrtc and "fallback"`);
    } catch (err) {
      problems.push(`fallback: ${err instanceof Error ? err.message : err}`);
    }
    log(`fallback: ${JSON.stringify(fb)}; discovery packets answered: ${fake.discoveries}`);
    if (fb.path !== "webrtc") return problems;
  } finally {
    await w.stop();
  }

  // Plays from the fake KVS peer: the wall's tile decodes frames, route lan.
  const play = (out.play = {});
  await evaluate(session, `location.hash = "#/"`);
  try {
    await waitFor(session, `document.querySelector('[data-camera=${JSON.stringify(cam.id)}][role="button"]')?.getAttribute("data-rtc") === "live"`, `${PATHS_CAMERA}'s tile did not play on the WebRTC path`, 45_000);
    await waitFor(session, `${framesOf(cam.id)} >= ${FRAMES}`, `${PATHS_CAMERA}'s tile decoded fewer than ${FRAMES} frames`, 20_000);
    play.frames = await evaluate(session, framesOf(cam.id));
    const s = await waitStatus(session, cam.id, (x) => x?.state === "live", 10_000);
    Object.assign(play, brief(s));
    // Drop only the fake camera's outbound UDP. Verify the existing
    // Electron video element presents new frames on the very same stream.
    const video = `document.querySelector('[data-camera=${JSON.stringify(cam.id)}] video[data-camera-video]')`;
    await evaluate(session, `(() => {
      const view = ${video};
      window.beforeGap = view.srcObject;
      window.presented = 0;
      const frame = () => {
        if (view.srcObject !== window.beforeGap) return;
        window.presented++;
        view.requestVideoFrameCallback(frame);
      };
      view.requestVideoFrameCallback(frame);
    })()`);
    await waitFor(session, "window.presented >= 3", "no frames presented before the interruption", 4000);
    const dials = () => kvs.log().split('"event":"dial"').length - 1;
    const prior = dials();
    kvs.child.stdin.write("pause\n");
    await sleep(2200);
    const frozen = await evaluate(session, "window.presented");
    await sleep(4100);
    const stopped = await evaluate(session, "window.presented");
    const stalled = await evaluate(session, `${video}.closest('[data-rtc]')?.dataset.rtc === 'reconnecting'`);
    const resumed = Date.now();
    kvs.child.stdin.write("resume\n");
    if (stopped !== frozen) throw new Error("fake camera traffic did not stop");
    if (!stalled) throw new Error("frozen video still reported live during the outage");
    await waitFor(session, `window.presented >= ${stopped + 3}`, "the player never presented new frames after packet loss", 5000);
    await waitFor(session, `${video}.closest('[data-rtc]')?.dataset.rtc === 'live'`, "recovered video still reported stalled", 2000);
    play.resumeMs = Date.now() - resumed;
    play.sameStream = await evaluate(session, `${video}.srcObject === window.beforeGap`);
    await evaluate(session, "window.beforeGap = null");
    play.redials = dials() - prior;
    if (!play.sameStream || play.redials) throw new Error("a short packet outage replaced a healthy session");
    if (s?.state !== "live" || s.path !== "webrtc" || s.route !== "lan") throw new Error(`stream.status: ${JSON.stringify(brief(s))}, wanted live on webrtc, route lan`);
  } catch (err) {
    play.frames ??= await evaluate(session, framesOf(cam.id)).catch(() => 0);
    problems.push(`signaling: ${err instanceof Error ? err.message : err}`);
  }
  log(`plays on WebRTC: ${JSON.stringify(play)}`);
  if (problems.some((p) => p.startsWith("signaling: "))) return problems;

  // The window says so: the tile badge, and the Camera view's Details (path and why).
  const shown = (out.shown = {});
  try {
    // The badge shows while the pointer is over the tile: hover it, as a person does, and read what is visible.
    await hoverTile(session, cam.id);
    shown.badge = await waitFor(session, visibleBadge(cam.id), `${PATHS_CAMERA}'s tile shows no stream badge on hover`, 10_000);
    await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
    await evaluate(session, `location.hash = ${JSON.stringify(`#/camera/${encodeURIComponent(cam.id)}`)}`);
    const ROWS = `(() => { const dl = document.querySelector("[data-camera-details] dl"); if (!dl) return null; const r = {}; for (const dt of dl.querySelectorAll("dt")) r[dt.textContent] = dt.nextElementSibling?.textContent ?? ""; return r; })()`;
    // Until the view has the live status (path and route), or 15 s; then whatever it says.
    const rows = (await waitFor(session, `(() => { const r = ${ROWS}; return r && r["Stream path"] === "Wyze cloud, LAN" ? r : null; })()`, "").catch(() => null)) ?? (await evaluate(session, ROWS)) ?? {};
    shown.path = rows["Stream path"] ?? null;
    shown.why = rows.Why ?? null;
    if (shown.badge !== "HD · Cloud" && shown.badge !== "SD · Cloud") throw new Error(`the tile badge says ${JSON.stringify(shown.badge)}, wanted "HD · Cloud"`);
    if (shown.path !== "Wyze cloud, LAN") throw new Error(`Details says Stream path ${JSON.stringify(shown.path)}, wanted "Wyze cloud, LAN"`);
    if (!/^Switched to Wyze cloud after 2 failed LAN tries/.test(shown.why ?? "")) throw new Error(`Details says Why ${JSON.stringify(shown.why)}, wanted the fallback`);
  } catch (err) {
    problems.push(`reason: ${err instanceof Error ? err.message : err}`);
  }
  log(`shown: ${JSON.stringify(shown)}`);

  if (shotsDir) {
    try {
      out.shots = await pathShots(session, cam.id, shotsDir);
      log(`shots: ${out.shots.join(", ")}`);
    } catch (err) {
      problems.push(`shots: ${err instanceof Error ? err.message : err}`);
    }
  }
  // A longer outage must escape the automatic cloud route. Give the fake
  // camera a new address that the fake host maps to a playing demo clip.
  // Only the window polls during recovery. Do not press Retry.
  try {
    await evaluate(session, 'location.hash = "#/"');
    const tile = `document.querySelector('[data-camera=${JSON.stringify(cam.id)}][role="button"]')`;
    await waitFor(session, `${tile}?.dataset.rtc === "live"`, "no cloud video before extended outage", 15_000);
    const device = fake.devicesOf(FAKE_EMAIL).find(d => d.mac === fake.unreachable.mac);
    device.device_params.ip = "192.0.2.91";
    kvs.child.stdin.write("pause\n");
    await waitFor(session, `${tile}?.textContent.includes("No video")`, "missing stream failure on an online camera", 25_000);
    await waitFor(session, `${tile}?.dataset.rtc === "live" && ${framesOf(cam.id)} >= ${FRAMES}`, "failed cloud route never returned to LAN", 75_000);
    const restored = await streamOf(session, cam.id);
    out.restored = brief(restored);
    if (restored?.path !== "tutk" || restored.reason !== "model" || restored.state !== "live") {
      throw new Error(`expected automatic LAN recovery, got ${JSON.stringify(out.restored)}`);
    }
    log(`after extended cloud outage: ${JSON.stringify(out.restored)}`);
  } catch (err) {
    problems.push(`recovery: ${err instanceof Error ? err.message : err}`);
  } finally {
    kvs.child.stdin.write("resume\n");
  }
  return problems;
}

/** Real input on demo video: swap tiles, then hold Talk with synthetic audio only. */
async function checkWallAndTalk(session) {
  const positions = `Array.from(document.querySelectorAll('[data-wall-grid] [data-camera]'), t => {
    const r = t.getBoundingClientRect();
    return { id: t.dataset.camera, x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })`;
  const [a, b] = await evaluate(session, positions);
  const mouse = (type, point) => session.send("Input.dispatchMouseEvent", {
    type, x: point.x, y: point.y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1,
  });
  const preview = `document.querySelector("[data-drag-preview]")`;
  const cleared = `!${preview}.checkVisibility() && !${preview}.querySelector("canvas").width && !document.querySelector("[data-dragging], [data-dropping]")`;
  await waitFor(session, `${framesOf(a.id)} > 0`, "no picture on the first tile before drag");
  await mouse("mousePressed", a);
  await mouse("mouseMoved", { ...a, x: a.x + 3 });
  await waitFor(session, cleared, "a small pointer movement started a drag");
  await mouse("mouseMoved", b);
  await waitFor(session, `${preview}.checkVisibility() && ${preview}.querySelector("canvas").width > 0 &&
    document.querySelector("[data-dragging]")?.dataset.camera === ${JSON.stringify(a.id)} &&
    document.querySelector("[data-dropping]")?.dataset.camera === ${JSON.stringify(b.id)} &&
    [...document.querySelectorAll("[data-dropping] [data-slot=video-chip]")].some(c => c.textContent.includes("Swap") && c.checkVisibility())`,
    "drag did not show the preview and the swap destination");
  for (const type of ["keyDown", "keyUp"]) {
    await session.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  await waitFor(session, cleared, "Escape left the drag preview or target on screen");
  await mouse("mouseReleased", b);
  await mouse("mousePressed", a);
  await mouse("mouseMoved", b);
  await mouse("mouseReleased", b);
  await waitFor(session, `(${positions})[0]?.id === ${JSON.stringify(b.id)} && (${positions})[1]?.id === ${JSON.stringify(a.id)}`, "drag did not swap the first two tiles");
  await waitFor(session, cleared, "dropping left the drag preview or target on screen");
  log("drag preview, swap target, Escape and drop passed");
  // A connected peer with a frozen picture must recover without a manual Retry.
  const tile = `document.querySelector('[data-camera=${JSON.stringify(b.id)}]')`;
  await waitFor(session, `${tile}?.dataset.rtc === "live"`, "no live picture after reorder");
  await evaluate(session, `${tile}.querySelector("video").pause()`);
  const holdingFrame = `${tile}.querySelector("[data-slot=video-chip] .bg-warning") &&
    !${tile}.textContent.includes("Reconnecting…") && !${tile}.textContent.includes("/3")`;
  await waitFor(session, `${tile}?.dataset.rtc === "reconnecting" && ${holdingFrame} &&
    getComputedStyle(${tile}.querySelector("video")).opacity === "1"`, "short stall should show only the warning dot over the clear picture", 6_000);
  await waitFor(session, `${holdingFrame} && ${tile}.querySelector("canvas").checkVisibility({ visibilityProperty: true })`,
    "player replacement lost the recent frame", 13_000);
  await waitFor(session, `${tile}?.dataset.rtc === "live" && !${tile}.querySelector("video").paused &&
    !${tile}.textContent.includes("Reconnecting…")`, "stalled video never recovered", 20_000);
  log("frozen tile reconnected and resumed playback");
  const spotlight = `${tile}.querySelector('button[aria-label="Spotlight"]')`;
  for (const on of [true, false]) {
    await evaluate(session, `${spotlight}.click()`);
    await waitFor(session, `!${spotlight}.disabled && ${spotlight}.getAttribute("aria-pressed") === "${on}"`, "the demo spotlight did not update");
  }
  log("demo spotlight changed on and off after drag and recovery");
  await evaluate(session, `location.hash = ${JSON.stringify("#/camera/" + encodeURIComponent(b.id))}`);
  const button = `document.querySelector('button[aria-label="Hold to talk"]')`;
  const point = await waitFor(session, `(() => {
    const r = ${button}?.getBoundingClientRect();
    return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`, "no Talk button on demo camera");
  // A generated stream even when the browser ignores the fake-device flag.
  await evaluate(session, `(() => {
    const context = new AudioContext();
    const tone = context.createOscillator();
    const dest = context.createMediaStreamDestination();
    // A voice-band tone plus low-frequency vibration on the microphone.
    const rumble = context.createOscillator();
    rumble.frequency.value = 35;
    for (const oscillator of [tone, rumble]) {
      const gain = context.createGain();
      gain.gain.value = 0.5;
      oscillator.connect(gain).connect(dest);
      oscillator.start();
    }
    navigator.mediaDevices.getUserMedia = async () => window.demoMic = dest.stream;
    // Loop the synthetic AAC tone back as a LAN producer packet. Check
    // decoded samples at Web Audio output without playing a real sound.
    const send = RTCDataChannel.prototype.send;
    const start = AudioBufferSourceNode.prototype.start;
    const copy = AudioData.prototype.copyTo;
    window.micLevels = [];
    AudioData.prototype.copyTo = function(samples, options) {
      copy.call(this, samples, options);
      if (this.sampleRate !== 16000 || this.numberOfFrames !== 1024) return;
      // Measure the decoded Talk signal before listener gain. Skip AAC priming.
      const amplitude = hz => {
        let x = 0, y = 0;
        for (let i = 0; i < samples.length; i++) {
          const angle = 2 * Math.PI * hz * i / 16000;
          x += samples[i] * Math.cos(angle);
          y += samples[i] * Math.sin(angle);
        }
        return 2 * Math.hypot(x, y) / samples.length;
      };
      if (amplitude(440) > 0.05) window.micLevels.push([amplitude(440), amplitude(35)]);
    };
    AudioBufferSourceNode.prototype.start = function(...args) {
      if (this.buffer?.sampleRate === 16000) {
        this.disconnect();
        const samples = this.buffer.getChannelData(0);
        if (samples.length === 1600) window.quietPeak = Math.max(...samples);
        if (samples.length === 1024 && samples.some(v => Math.abs(v) > 0.01)) window.heardTone = true;
      }
      return start.apply(this, args);
    };
    RTCDataChannel.prototype.send = function(data) {
      if (this.label === "listen") window.listening = data === "on" ? this : null;
      if (this.label.startsWith("talk:") && window.listening && data[0] === 255) {
        const raw = data.subarray(data[1] & 1 ? 7 : 9);
        const packet = new Uint8Array(4 + raw.length);
        packet.set([2, 1, 62, 128]);
        packet.set(raw, 4);
        window.listening.dispatchEvent(new MessageEvent("message", { data: packet.buffer }));
      }
      return send.call(this, data);
    };
    window.restoreAudio = () => {
      RTCDataChannel.prototype.send = send;
      AudioData.prototype.copyTo = copy;
      AudioBufferSourceNode.prototype.start = start;
      context.close();
    };
    document.querySelector('button[aria-label="Unmute"]').click();
  })()`);
  await waitFor(session, '!!window.listening', "unmute did not subscribe");
  await waitFor(session, `(() => {
    const packet = new DataView(new ArrayBuffer(4 + 1600 * 2));
    packet.setUint32(0, 0x01013e80);
    for (let i = 0; i < 1600; i++) packet.setInt16(4 + 2 * i, 655 * Math.sin(i * Math.PI / 20), true);
    window.listening.dispatchEvent(new MessageEvent("message", { data: packet.buffer }));
    return window.quietPeak > 0;
  })()`, "no playback of quiet PCM");
  await mouse("mousePressed", point);
  await waitFor(session, `${button}?.getAttribute('aria-pressed') === "true"`, "no encoded microphone frames", 7000);
  await waitFor(session, 'window.heardTone && window.micLevels.length >= 8', "missing synthetic AAC playback", 5000);
  const { quiet, voice, rumble } = await evaluate(session, `(() => {
    const frames = window.micLevels.slice(-6);
    const mean = n => frames.reduce((sum, frame) => sum + frame[n], 0) / frames.length;
    return { quiet: window.quietPeak, voice: mean(0), rumble: mean(1) };
  })()`);
  await mouse("mouseReleased", a);
  await evaluate(session, `document.querySelector('button[aria-label="Mute"]').click()`);
  await waitFor(session, 'window.listening === null', "mute did not unsubscribe");
  await evaluate(session, 'window.restoreAudio()');
  await waitFor(session, `window.demoMic?.getAudioTracks()[0].readyState === "ended" && ${button}?.getAttribute('aria-pressed') === "false"`, "Talk did not release capture");
  log(`audio levels: quiet PCM gain ×${(quiet / 0.02).toFixed(2)}, Talk 440 Hz ${voice.toFixed(3)}, 35 Hz ${rumble.toFixed(3)}`);
  if (quiet < 0.07 || quiet > 0.09 || voice < 0.25 || rumble > voice * 0.2) {
    throw new Error("unexpected playback gain or microphone frequency response");
  }
  log("swapped live tiles and sent synthetic audio, release outside stopped the track");
}

/** Moves the pointer to the centre of the camera's wall tile. */
async function hoverTile(session, id) {
  const box = await waitFor(session, `(() => { const r = document.querySelector('[data-camera=${JSON.stringify(id)}][role="button"]')?.getBoundingClientRect(); return r && r.width > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`, "no tile to hover");
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
}

/** The tile's stream badge text ("HD · Cloud") when it is on screen (every box up to the tile fully opaque), else null. */
const visibleBadge = (id) => `(() => {
  const tile = document.querySelector('[data-camera=${JSON.stringify(id)}][role="button"]');
  const el = [...(tile?.querySelectorAll("*") ?? [])].reverse().find((e) => /^(HD|SD) · [A-Za-z]+$/.test(e.textContent.trim()));
  if (!el) return null;
  let opacity = 1;
  for (let e = el; e && e !== tile.parentElement; e = e.parentElement) opacity *= Number(getComputedStyle(e).opacity);
  return opacity > 0.99 && el.getBoundingClientRect().width > 0 ? el.textContent.trim() : null;
})()`;

/** Polls one camera's status until `test` passes; resolves with the last status. */
async function waitStatus(session, id, test, ms) {
  const deadline = Date.now() + ms;
  let s = null;
  while (Date.now() < deadline) {
    s = await streamOf(session, id);
    if (test(s)) return s;
    await sleep(200);
  }
  return s;
}

/** A PNG of the element's box (plus `pad`), in `file`. */
async function shootElement(session, selector, file, pad = 16) {
  const box = await waitFor(session, `(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && r.width > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })()`, `nothing to shoot at ${selector}`);
  const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: box.height + 2 * pad, scale: 1 };
  const { data } = await session.send("Page.captureScreenshot", { format: "png", clip });
  writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}

/** The Camera view's Details and the camera's wall tile (badge showing), light and dark, in the default theme. */
async function pathShots(session, id, dir) {
  mkdirSync(dir, { recursive: true });
  const files = [];
  const tile = `[data-camera=${JSON.stringify(id)}][role="button"]`;
  await session.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  for (const theme of ["light", "dark"]) {
    await session.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
    await evaluate(session, `localStorage.setItem(${JSON.stringify(THEME_KEY)}, ${JSON.stringify(JSON.stringify({ mode: theme }))}); location.hash = ${JSON.stringify(`#/camera/${encodeURIComponent(id)}`)}`);
    await session.send("Page.reload");
    await sleep(200);
    await waitForApp(session);
    await waitFor(session, `document.querySelector('[data-slot="camera-video-column"] [data-camera=${JSON.stringify(id)}]')?.getAttribute("data-rtc") === "live"`, "the Camera view did not play the camera", 45_000);
    await waitFor(session, `(document.querySelector("[data-camera-details]")?.textContent ?? "").includes("Switched to")`, "Details shows no reason");
    await sleep(500);
    files.push(await shootElement(session, "[data-camera-details]", join(dir, `paths-details-${theme}.png`)));
    await evaluate(session, `location.hash = "#/"`);
    await waitFor(session, `document.querySelector(${JSON.stringify(tile)})?.getAttribute("data-rtc") === "live" && ${framesOf(id)} > 0`, "the tile did not play", 45_000);
    await hoverTile(session, id);
    await waitFor(session, visibleBadge(id), "the badge did not show on hover");
    await sleep(300);
    files.push(await shootElement(session, tile, join(dir, `paths-tile-${theme}.png`), 8));
    await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
  }
  return files;
}

// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
    process.stdout.write(`${/\/\*\*([\s\S]*?)\*\//.exec(src)[1].replace(/^ \* ?/gm, "")}\n`);
    return { ok: true };
  }
  if (opts.root === repo) await ensureBuild({ force: opts.build, skip: opts.noBuild });
  if (!existsSync(join(opts.root, "out/main/index.js"))) throw new Error(`No build in ${opts.root}/out`);
  log(`app: ${opts.root}`);
  log(`streamd: ${existsSync(join(opts.root, "resources/bin", STREAMD)) ? "present" : "missing"}`);

  const scratch = mkdtempSync(join(tmpdir(), opts.paths ? "cam-ui-M6.12-e2e-" : opts.events ? "cam-ui-M5.11-e2e-" : opts.camera ? "cam-ui-M4.11-e2e-" : opts.fake ? "cam-ui-M3.12-e2e-" : "cam-ui-M2.9-e2e-"));
  const userData = join(scratch, "user-data");
  const xdg = join(scratch, "xdg-config");
  mkdirSync(userData, { recursive: true });
  mkdirSync(xdg, { recursive: true });
  let fake = null;
  let account = null;
  let camera = null;
  let events = null;
  let paths = null;
  let kvs = null;
  let timeZone = null;
  if (opts.fake) {
    // In this process, so the run can break it on purpose; never a real Wyze host.
    const { startFakeWyze, PATHS } = await import(pathToFileURL(join(repo, "test/fake-wyze/server.ts")).href);
    const fx = await import(pathToFileURL(join(repo, "test/fake-wyze/fixtures.ts")).href);
    const { ACCOUNTS } = fx;
    account = ACCOUNTS.find((a) => a.email === FAKE_EMAIL);
    if (opts.paths) {
      // The fake KVS peer first: the fake Wyze's get-streams points at it. Broken: it never answers.
      try {
        kvs = await startFakeKvs(buildFakeKvs(scratch), opts.breakSignaling ? "silent" : "play");
      } catch (err) {
        rmSync(scratch, { recursive: true, force: true });
        throw err;
      }
      log(`fake KVS peer: ${kvs.origin}${opts.breakSignaling ? " (never answers, on purpose)" : ""}`);
    }
    fake = await startFakeWyze(opts.paths ? { signalingOrigin: kvs.origin, unreachable: true } : {});
    // Every --fake run plays against the fake and nothing else: no loopback origin, no app (M5's near miss).
    if (!isFakeOrigin(fake.origin)) {
      await fake.close();
      kvs?.child.stdin.end();
      rmSync(scratch, { recursive: true, force: true });
      throw new Error("--fake: the fake Wyze gave no loopback origin (http://127.0.0.1:<port>); refusing to start the app");
    }
    if (opts.breakSignin) fake.failNext({ kind: "500", path: "/api/user/login", times: 1_000 });
    log(`fake Wyze: ${fake.origin}${opts.breakSignin ? " (sign-in broken on purpose)" : ""}`);
    if (opts.events) {
      const { PATHS } = await import(pathToFileURL(join(repo, "test/fake-wyze/server.ts")).href);
      // Clips go to the run's temp dir (Save clip uses the snapshot folder). Broken: the folder is a file.
      const snapshotDir = join(scratch, "clips");
      if (opts.breakSave) writeFileSync(snapshotDir, "not a folder\n");
      writeFileSync(join(userData, "settings.json"), JSON.stringify({ snapshotDir }));
      // Broken list: every event list request answers 500. Broken player: the clip is not decodable (set once the list shows).
      if (opts.breakList) fake.failNext({ kind: "500", path: PATHS.eventList, times: 100_000 });
      // The app's local midnight falls in the hour before the earliest of the cameras' newest events
      // (a whole-hour time zone, TZ for the app only), so whenever the run starts every camera has
      // events today (the today strip) and yesterday (two day groups).
      const newest = fake.devicesOf(FAKE_EMAIL).map((d) => fx.events(d, fake.eventsAt)).filter((l) => l.length).map((l) => Math.max(...l.map((e) => e.event_ts)));
      const midnight = Math.floor((Math.min(...newest) - 1) / 3_600_000) * 3_600_000;
      let offset = (24 - new Date(midnight).getUTCHours()) % 24;
      if (offset > 14) offset -= 24;
      timeZone = offset === 0 ? "UTC" : `Etc/GMT${offset > 0 ? "-" : "+"}${Math.abs(offset)}`;
      events = { fake, PATHS, fx, snapshotDir, midnight, breaks: { player: !!opts.breakPlayer } };
      const broken = Object.entries({ list: opts.breakList, player: opts.breakPlayer, save: opts.breakSave }).filter(([, v]) => v).map(([k]) => k);
      log(`events checks; app time zone ${timeZone}; clips in ${snapshotDir}${broken.length ? ` (broken on purpose: ${broken.join(", ")})` : ""}`);
    }
    if (opts.paths) {
      paths = { fake, kvs, PATHS, shotsDir: opts.shots ?? null };
      log(`paths checks; ${fake.unreachable ? `${PATHS_CAMERA} is unreachable on TUTK at ${fake.unreachable.address}` : "no unreachable camera"}`);
    }
    if (opts.camera) {
      const { PATHS, FAKE_CODES } = await import(pathToFileURL(join(repo, "test/fake-wyze/server.ts")).href);
      // Snapshots go to the run's temp dir. Broken: the folder is a file, so no snapshot can be saved.
      const snapshotDir = join(scratch, "snapshots");
      if (opts.breakSnapshot) writeFileSync(snapshotDir, "not a folder\n");
      writeFileSync(join(userData, "settings.json"), JSON.stringify({ snapshotDir }));
      const breaks = { control: !!opts.breakControl, confirm: !!opts.breakConfirm };
      camera = { fake, PATHS, FAKE_CODES, snapshotDir, breaks };
      log(`camera checks; snapshots in ${snapshotDir}${opts.breakControl || opts.breakConfirm || opts.breakSnapshot ? ` (broken on purpose: ${Object.entries({ control: opts.breakControl, confirm: opts.breakConfirm, snapshot: opts.breakSnapshot }).filter(([, v]) => v).map(([k]) => k).join(", ")})` : ""}`);
    }
  }
  const streamdLog = join(scratch, "streamd.log");
  const appRoot = opts.fake ? stageWithStreamdLog(opts.root, scratch, streamdLog) : opts.root;
  // --paths hovers a tile: headless ozone reports no mouse unless told (as scripts/ui-shot.mjs).
  const hover = opts.paths && process.platform === "linux" ? ["--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4"] : [];
  const app = launch(appRoot, userData, { ...childEnv(userData, xdg, fake?.origin), ...(timeZone ? { TZ: timeZone } : {}) }, !opts.fake, hover);
  const result = { ok: false, mode: opts.fake ? "fake" : "demo", frames: 0, streamd: [], streamdExited: null };
  const problems = [];
  try {
    const page = await pageTarget(await app.endpoint);
    const session = cdp(page.webSocketDebuggerUrl);
    await session.open;
    await session.send("Runtime.enable");
    await waitForApp(session);
    result.appPid = app.child.pid;
    if (opts.fake) {
      problems.push(...(await fakeChecks(session, { userData, account, timeout: opts.timeout, result, streamdLog, camera, events, paths })));
      result.streamd = result.streamdSignedIn ?? streamdPids(app.child.pid);
    } else {
      // The wall is the start route; make sure of it.
      await evaluate(session, `location.hash = "#/"`);
      const seen = await evaluate(session, `(${PAGE_CHECK})(${JSON.stringify({ want: FRAMES, timeout: opts.timeout })})`);
      Object.assign(result, seen);
      log(`frames: ${JSON.stringify(seen)}`);
      if (seen.frames >= FRAMES) await checkWallAndTalk(session);
      result.streamd = streamdPids(app.child.pid);
    }
    log(`streamd pids under the app: ${result.streamd.join(", ") || "none"}`);
    // Quit the way a person does: close the window (window-all-closed quits the app).
    await evaluate(session, "window.close()").catch(() => {});
    session.close();
    const quit = await Promise.race([app.exited, sleep(10_000).then(() => null)]);
    if (!quit) throw new Error("The app did not quit within 10s of closing its window");
    log(`app exited (${quit.signal ?? quit.code})`);
    result.appExit = quit;
    const deadline = Date.now() + 5_000;
    while (result.streamd.some(alive) && Date.now() < deadline) await sleep(100);
    result.streamdExited = !result.streamd.some(alive);
  } finally {
    if (app.child.exitCode === null && app.child.signalCode === null) app.child.kill("SIGKILL");
    for (const pid of result.streamd) if (alive(pid)) process.kill(pid, "SIGKILL");
    await fake?.close();
    kvs?.child.stdin.end();
    if (kvs && kvs.child.exitCode === null) await Promise.race([new Promise((r) => kvs.child.once("exit", r)), sleep(3_000).then(() => kvs.child.kill("SIGKILL"))]);
    rmSync(scratch, { recursive: true, force: true });
  }

  if (result.videos === 0) problems.push("the wall has no camera <video>");
  if (!result.streamd.length) problems.push("no cam-ui-streamd process was running under the app");
  if (result.frames < FRAMES) problems.push(`decoded ${result.frames} frame(s), wanted ${FRAMES}`);
  if (result.appExit && (result.appExit.code !== 0 || result.appExit.signal)) problems.push(`the app exited with ${result.appExit.signal ?? result.appExit.code}, not 0`);
  if (result.streamd.length && !result.streamdExited) problems.push("cam-ui-streamd was still running 5s after the app quit");
  result.ok = problems.length === 0;
  result.problems = problems;
  if (!result.ok) result.appLog = app.output().split("\n").slice(-40).join("\n");
  return result;
}

let result;
try {
  result = await main();
} catch (err) {
  result = { ok: false, problems: [err instanceof Error ? err.message : String(err)] };
}
if (result.ok) log("ok");
else process.stderr.write(`[e2e-smoke] FAILED:\n${result.problems.map((p) => `  ${p}`).join("\n")}\n${result.appLog ? `app log (last lines):\n${result.appLog}\n` : ""}`);
if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify(result)}\n`);
process.exitCode = result.ok ? 0 : 1;
