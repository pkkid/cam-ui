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
 * player has connected (`data-rtc="live"`, src/renderer/src/features/wall).
 * The page only uses the app's own player, which signals through
 * `window.cam.execute("stream.connect")`; it never sees the stream
 * server's port or token.
 *
 * `--fake` runs live mode against the fake Wyze (test/fake-wyze/, started
 * in this process on a random 127.0.0.1 port, `CAM_UI_FAKE_ORIGIN` set as
 * `pnpm dev:fake` does) instead of demo mode. It signs in the way a person
 * does, from Settings, Camera accounts, with an account that asks for a
 * code (`totp@example.com`, 123456), waits for Cameras found, opens the
 * wall and checks frames as above. Then it signs out (Sign out…, confirmed)
 * and checks the stream server process exited (the last account signed
 * out) and none runs under the app after the wall opens again, no tile
 * video, and the brand's secrets section is gone from session.json. While
 * signed in it reads streamd's own camera count (its `cameras` log line,
 * through a wrapper in a staged copy of the app). With a real keychain the section must exist while signed
 * in; without one (memory only) session.json must never be written. The
 * app is quit last; in demo mode streamd must exit with it.
 *   --break-signin     the fake answers 500 to every sign-in, so the run must fail
 *                      (proves the check fails when sign-in breaks)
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
    else if (arg === "--help") opts.help = true;
    else if (arg === "--root") opts.root = resolve(argv[++i]);
    else if (arg === "--timeout") opts.timeout = Number(argv[++i]);
    else throw new Error(`Unknown option ${arg}`);
  }
  if (!Number.isFinite(opts.timeout) || !(opts.timeout > 0)) throw new Error("--timeout must be a positive number of ms");
  if (opts.breakSignin && !opts.fake) throw new Error("--break-signin needs --fake");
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

/** Demo mode, or live mode against the fake Wyze at `fakeOrigin` (as `pnpm dev:fake`). */
function childEnv(userData, xdg, fakeOrigin = null) {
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

function launch(root, userData, env, demo = true) {
  const electron = createRequire(import.meta.url)("electron");
  // DevTools on a random port; the app prints the endpoint it picked.
  const args = [join(root, "out/main/index.js"), `--user-data-dir=${userData}`, "--remote-debugging-port=0", ...(demo ? ["--demo"] : [])];
  if (process.platform === "linux") args.push("--ozone-platform=headless", "--ozone-override-screen-size=3840,2160", "--disable-gpu");
  // Video plays without a click in this run only (the app itself never needs autoplay with sound).
  args.push("--autoplay-policy=no-user-gesture-required");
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
  for (let t = Date.now() + 10000; !live() && Date.now() < t; ) await sleep(100);
  const connected = live() > 0;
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
  );
  await clickButton(session, "Open the wall", DIALOG);
  await waitFor(session, `!document.querySelector('${DIALOG}') && (location.hash === "" || location.hash === "#/")`, "Open the wall did not open the wall");
  return found;
}

/** Sign out… on the brand's row, confirmed; then wait until the row says signed out. */
async function signOut(session) {
  await evaluate(session, `location.hash = "#/settings/account"`);
  await waitFor(session, `!!document.querySelector('#settings-account [data-brand][data-signed-in="true"]')`, "Camera accounts does not show the account signed in");
  await clickButton(session, "Sign out…", "#settings-account");
  await clickButton(session, "Sign out");
  await waitFor(session, `!!document.querySelector('#settings-account [data-brand][data-signed-in="false"]')`, "Sign out did not sign out");
}

/** The brand sections in session.json: null when there is no file. A file that cannot be read or parsed fails the run. */
function sessionSections(userData) {
  let raw;
  try {
    raw = readFileSync(join(userData, "session.json"), "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
  return Object.keys(JSON.parse(raw).brands ?? {});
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
const pageCommand = (session, id, params = {}) => evaluate(session, `window.cam.execute(${JSON.stringify(id)}, ${JSON.stringify(params)})`);

/**
 * The --fake checks between start and quit. Fills `result` and returns the
 * problems found; frames are checked by the caller as in demo mode.
 */
async function fakeChecks(session, { userData, account, timeout, result, streamdLog }) {
  const problems = [];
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
  result.sectionsSignedOut = sessionSections(userData);
  log(`streamd cameras: ${result.streamdCamerasSignedIn} while signed in`);
  log(`after sign-out: streamd ${result.streamdExitedOnSignOut ? "exited" : "still running"}, running now: ${result.streamdAfterSignOut.join(", ") || "none"}, ${result.videosAfterSignOut} tile video(s), session.json sections ${JSON.stringify(result.sectionsSignedOut)}`);
  if (!(result.streamdCamerasSignedIn > 0)) problems.push(`streamd held ${result.streamdCamerasSignedIn} camera(s) while signed in`);
  if (!result.streamdExitedOnSignOut) problems.push("the stream server was still running 10s after the last sign-out");
  if (result.streamdAfterSignOut.length) problems.push(`a stream server is running after sign-out (${result.streamdAfterSignOut.join(", ")})`);
  if (result.videosAfterSignOut !== 0) problems.push(`the wall still has ${result.videosAfterSignOut} camera <video> after sign-out`);
  if (result.sectionsSignedOut?.includes(result.brand)) problems.push(`session.json still has a ${result.brand} section after sign-out`);
  return problems;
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

  const scratch = mkdtempSync(join(tmpdir(), opts.fake ? "cam-ui-M3.12-e2e-" : "cam-ui-M2.9-e2e-"));
  const userData = join(scratch, "user-data");
  const xdg = join(scratch, "xdg-config");
  mkdirSync(userData, { recursive: true });
  mkdirSync(xdg, { recursive: true });
  let fake = null;
  let account = null;
  if (opts.fake) {
    // In this process, so the run can break it on purpose; never a real Wyze host.
    const { startFakeWyze } = await import(pathToFileURL(join(repo, "test/fake-wyze/server.ts")).href);
    const { ACCOUNTS } = await import(pathToFileURL(join(repo, "test/fake-wyze/fixtures.ts")).href);
    account = ACCOUNTS.find((a) => a.email === FAKE_EMAIL);
    fake = await startFakeWyze();
    if (opts.breakSignin) fake.failNext({ kind: "500", path: "/api/user/login", times: 1_000 });
    log(`fake Wyze: ${fake.origin}${opts.breakSignin ? " (sign-in broken on purpose)" : ""}`);
  }
  const streamdLog = join(scratch, "streamd.log");
  const appRoot = opts.fake ? stageWithStreamdLog(opts.root, scratch, streamdLog) : opts.root;
  const app = launch(appRoot, userData, childEnv(userData, xdg, fake?.origin), !opts.fake);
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
      problems.push(...(await fakeChecks(session, { userData, account, timeout: opts.timeout, result, streamdLog })));
      result.streamd = result.streamdSignedIn ?? streamdPids(app.child.pid);
    } else {
      // The wall is the start route; make sure of it.
      await evaluate(session, `location.hash = "#/"`);
      const seen = await evaluate(session, `(${PAGE_CHECK})(${JSON.stringify({ want: FRAMES, timeout: opts.timeout })})`);
      Object.assign(result, seen);
      log(`frames: ${JSON.stringify(seen)}`);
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
