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
 * `<video>` (getVideoPlaybackQuality). If the wall has no `<video>` yet, the
 * check opens its own RTCPeerConnection in the page and signals it through
 * `window.cam.execute("stream.connect")`, the same IPC path the player uses;
 * the page never sees the stream server's port or token.
 *
 * Never shows a window: CAM_UI_HEADLESS=1 (offscreen), and on Linux no
 * DISPLAY or WAYLAND_DISPLAY and `--ozone-platform=headless`, as in
 * scripts/ui-shot.mjs. Never a real camera: demo mode only.
 *
 * Exits 0 when frames were decoded and streamd exited after the app; 1
 * otherwise, with the reason on stderr.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
    else if (arg === "--help") opts.help = true;
    else if (arg === "--root") opts.root = resolve(argv[++i]);
    else if (arg === "--timeout") opts.timeout = Number(argv[++i]);
    else throw new Error(`Unknown option ${arg}`);
  }
  if (!Number.isFinite(opts.timeout) || !(opts.timeout > 0)) throw new Error("--timeout must be a positive number of ms");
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

function childEnv(userData, xdg) {
  const env = { ...process.env, CAM_UI_HEADLESS: "1", CAM_UI_DEMO: "1", CAM_UI_USER_DATA_DIR: userData, XDG_CONFIG_HOME: xdg };
  for (const k of ["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL"]) delete env[k];
  if (process.platform === "linux") {
    delete env.DISPLAY;
    delete env.WAYLAND_DISPLAY;
  }
  return env;
}

function launch(root, userData, env) {
  const electron = createRequire(import.meta.url)("electron");
  // DevTools on a random port; the app prints the endpoint it picked.
  const args = [join(root, "out/main/index.js"), `--user-data-dir=${userData}`, "--remote-debugging-port=0", "--demo"];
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
 * Waits for a wall tile `<video>` that has decoded `want` frames. With no
 * `<video>` on the wall, plays the first camera through its own
 * RTCPeerConnection over `stream.connect` instead. Resolves with what it saw.
 */
const PAGE_CHECK = String.raw`async ({ want, timeout }) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const decoded = (v) => v.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
  // Give the wall a moment to mount its players.
  let tiles = [];
  for (let t = Date.now() + 3000; Date.now() < t; await sleep(100)) {
    tiles = [...document.querySelectorAll("video")];
    if (tiles.length) break;
  }
  if (tiles.length) {
    const deadline = Date.now() + timeout;
    let best = 0;
    while (Date.now() < deadline) {
      best = Math.max(0, ...tiles.map(decoded));
      if (best >= want) break;
      await sleep(200);
      tiles = [...document.querySelectorAll("video")];
    }
    return { via: "wall", videos: tiles.length, frames: best, width: Math.max(0, ...tiles.map((v) => v.videoWidth)) };
  }
  // No player on the wall yet: the same signaling path, driven from here.
  // The first camera the stream server has live (some demo cameras are offline on purpose).
  let camera = null;
  let states = [];
  for (let t = Date.now() + 8000; !camera && Date.now() < t; ) {
    const status = await window.cam.execute("stream.status", {});
    if (!status.ok) return { via: "peer", error: "stream.status: " + status.error.code };
    states = status.result.map((s) => s.state);
    camera = status.result.find((s) => s.state === "live")?.camera ?? null;
    if (!camera) await sleep(250);
  }
  if (!camera) return { via: "peer", error: "no camera is live on the stream server (states: " + states.join(", ") + ")" };
  const pc = new RTCPeerConnection();
  pc.addTransceiver("video", { direction: "recvonly" });
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.style.cssText = "position:fixed;left:0;top:0;width:320px;height:180px";
  pc.ontrack = (e) => {
    video.srcObject = e.streams[0] ?? new MediaStream([e.track]);
    void video.play().catch(() => {});
  };
  document.body.append(video);
  try {
    await pc.setLocalDescription(await pc.createOffer());
    // streamd answers with every candidate inside (no trickle), so send the offer once gathering is done.
    for (let t = Date.now() + 5000; pc.iceGatheringState !== "complete" && Date.now() < t; ) await sleep(50);
    const res = await window.cam.execute("stream.connect", { camera, offer: pc.localDescription.sdp });
    if (!res.ok) return { via: "peer", camera, error: "stream.connect: " + JSON.stringify(res.error) };
    await pc.setRemoteDescription({ type: "answer", sdp: res.result.answer });
    // The frame wait starts once signaling is done, so slow signaling cannot eat it.
    const deadline = Date.now() + timeout;
    let frames = 0;
    while (Date.now() < deadline) {
      frames = decoded(video);
      if (frames >= want) break;
      await sleep(200);
    }
    const ice = pc.iceConnectionState;
    return { via: "peer", camera, frames, ice, connected: ice === "connected" || ice === "completed", width: video.videoWidth };
  } finally {
    pc.close();
    video.remove();
  }
}`;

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

  const scratch = mkdtempSync(join(tmpdir(), "cam-ui-M2.9-e2e-"));
  const userData = join(scratch, "user-data");
  const xdg = join(scratch, "xdg-config");
  mkdirSync(userData, { recursive: true });
  mkdirSync(xdg, { recursive: true });
  const app = launch(opts.root, userData, childEnv(userData, xdg));
  const result = { ok: false, frames: 0, streamd: [], streamdExited: null };
  try {
    const page = await pageTarget(await app.endpoint);
    const session = cdp(page.webSocketDebuggerUrl);
    await session.open;
    await session.send("Runtime.enable");
    await waitForApp(session);
    // The wall is the start route; make sure of it.
    await evaluate(session, `location.hash = "#/"`);
    const seen = await evaluate(session, `(${PAGE_CHECK})(${JSON.stringify({ want: FRAMES, timeout: opts.timeout })})`);
    Object.assign(result, seen);
    log(`frames: ${JSON.stringify(seen)}`);
    result.streamd = streamdPids(app.child.pid);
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
    rmSync(scratch, { recursive: true, force: true });
  }

  const problems = [];
  if (result.error) problems.push(result.error);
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
