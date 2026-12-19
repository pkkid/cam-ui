import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, vi } from "vitest";
import { PLAIN } from "../fake-wyze/fixtures";

export const enabled = process.env.npm_lifecycle_event === "test:e2e" || process.env.CAM_UI_E2E === "1";
export const wait = { timeout: 25_000, interval: 100 };

const root = resolve(__dirname, "../..");
export function buildApp() {
  for (const script of ["streamd", "build"]) execFileSync("pnpm", [script], { cwd: root });
}

// Count actual producer starts, including a restart behind the same viewer.
// As in e2e-smoke, stage only the build and tee the worker's scrubbed stderr.
async function stage(dir: string) {
  const bin = join(dir, "resources/bin/cam-ui-streamd");
  await mkdir(join(dir, "resources/bin"), { recursive: true });
  for (const name of ["out", "package.json"]) await cp(join(root, name), join(dir, name), { recursive: true });
  for (const name of ["test", "node_modules"]) await symlink(join(root, name), join(dir, name));
  await symlink(join(root, "resources/bin/cam-ui-streamd"), bin + ".real");
  await writeFile(bin, '#!/bin/bash\nexec "$0.real" "$@" 2> >(tee -a "$0.log" >&2)\n', { mode: 0o700 });
  return async () => {
    const lines = (await readFile(bin + ".log", "utf8")).split("\n").slice(0, -1);
    return lines.map(line => JSON.parse(line)).filter(e => e.event === "live").map(e => e.camera as string);
  };
}

export type Evaluate = (js: string) => Promise<unknown>;

type Memory = { heap: number; nodes: number; listeners: number };

// Drive the built renderer, preload, engine and fake sources together. Each
// session has its own profile, hidden display, fake and random DevTools port.
export async function openApp(origin: string | null, run: (evaluate: Evaluate, starts: () => Promise<string[]>, memory: () => Promise<Memory>) => Promise<void>) {
  if (origin !== null && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error("Expected loopback fake");
  const dir = await mkdtemp(join(tmpdir(), "cam-ui-settings-"));
  const env: NodeJS.ProcessEnv = { ...process.env, CAM_UI_HEADLESS: "1", CAM_UI_USER_DATA_DIR: dir, XDG_CONFIG_HOME: dir };
  for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "CAM_UI_FAKE_ORIGIN", "CAM_UI_DEMO"]) delete env[key];
  if (origin) env.CAM_UI_FAKE_ORIGIN = origin;
  else env.CAM_UI_DEMO = "1";
  const starts = await stage(dir);
  const app = spawn(createRequire(import.meta.url)("electron"), [
    join(dir, "out/main/index.js"), "--use-fake-device-for-media-stream", `--user-data-dir=${dir}`, "--remote-debugging-port=0",
    "--ozone-platform=headless", "--disable-gpu", "--autoplay-policy=no-user-gesture-required",
  ], { env, stdio: ["ignore", "ignore", "pipe"] });
  const exited = once(app, "exit");
  let port: string | undefined;
  app.stderr.on("data", line => { port ??= /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(String(line))?.[1]; });
  let ws: WebSocket | undefined;
  try {
    const page = await vi.waitFor(async () => {
      if (!port) throw new Error("Waiting for headless Electron");
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const target = targets.find((t: { type: string; url: string }) => t.type === "page" && t.url.startsWith("file:"));
      if (!target) throw new Error("Waiting for the built app");
      return target.webSocketDebuggerUrl;
    }, wait);
    const socket = new WebSocket(page);
    ws = socket;
    await once(socket, "open");
    let id = 0;
    async function send(method: string, params = {}) {
      socket.send(JSON.stringify({ id: ++id, method, params }));
      const [event] = await once(socket, "message");
      const message = JSON.parse(event.data);
      if (message.id !== id || message.error || message.result.exceptionDetails) throw new Error("Renderer evaluation failed");
      return message.result;
    }
    async function evaluate(expression: string) {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      return result.result.value as unknown;
    }
    async function memory() {
      await send("HeapProfiler.collectGarbage");
      const { usedSize } = await send("Runtime.getHeapUsage");
      const { nodes, jsEventListeners } = await send("Memory.getDOMCounters");
      return { heap: usedSize, nodes, listeners: jsEventListeners };
    }
    await vi.waitFor(async () => expect(await evaluate("!!window.cam && !!document.querySelector('#root > *')")).toBe(true), wait);
    if (origin) {
      const { email, password, keyId, apiKey } = PLAIN;
      const fields = JSON.stringify({ email, password, keyId, apiKey });
      expect(await evaluate(`window.cam.execute("auth.login.start", {brand:"wyze",fields:${fields}}).then(r => r.ok)`)).toBe(true);
      expect(await evaluate('window.cam.execute("camera.import", {brand:"wyze"}).then(r => r.ok)')).toBe(true);
    }
    await run(evaluate, starts, memory);
  } finally {
    ws?.close();
    app.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
}

export function panel(evaluate: Evaluate) {
  const until = (js: string) => vi.waitFor(async () => expect(await evaluate(js), js).toBe(true), wait);
  const click = (selector: string) => evaluate(`{
    const element = document.querySelector('${selector}');
    element.focus();
    element.click();
  }`);
  const toggle = '[aria-labelledby="control-notifications"]';
  const read = (on: boolean) => until(`document.querySelector('${toggle}:not([data-disabled])')?.getAttribute("aria-checked") === "${on}"`);
  const confirm = async (label: string) => {
    const button = `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent === "${label}")`;
    await until(`!!${button}`);
    await evaluate(`${button}.click()`);
    await until(`!document.querySelector('[role="dialog"]')`);
  };
  const open = async (name: string) => {
    const hash = await evaluate(`window.cam.execute("camera.list").then(r => "#/camera/" + encodeURIComponent(r.result.find(c => c.name === "${name}").id))`);
    await evaluate(`location.hash = ${JSON.stringify(hash)}`);
    await until(`(() => {
      const video = document.querySelector('[data-slot="camera-video-column"] video[data-camera-video]');
      return !!video?.videoWidth && "#/camera/" + encodeURIComponent(video.dataset.cameraVideo) === ${JSON.stringify(hash)};
    })()`);
  };
  return { until, click, toggle, read, confirm, open };
}
