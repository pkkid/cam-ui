/** Headless controls, including contradictory reads and late replies from the fake. */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { nodeHost, runCli } from "../../src/cli";
import { createMcpServer } from "../../src/cli/mcp";
import { demoEngine, runOk } from "../../src/core/commands/testkit";
import { createDemoBackend, DEMO_IDS } from "../../src/core/demo";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PLAIN, SETTINGS_MAC, settingsFixtures } from "../fake-wyze/fixtures";
import { PATHS, startFakeWyze } from "../fake-wyze/server";

const enabled = process.env.npm_lifecycle_event === "test:e2e" || process.env.CAM_UI_E2E === "1";
const wait = { timeout: 25_000, interval: 100 };

// Drive the built renderer, preload, engine and fake sources together. Each
// session has its own profile, hidden display, fake and random DevTools port.
async function openApp(origin: string | null, run: (evaluate: (js: string) => Promise<unknown>) => Promise<void>) {
  if (origin !== null && !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error("Expected loopback fake");
  const dir = await mkdtemp(join(tmpdir(), "cam-ui-M8.7-"));
  const env: NodeJS.ProcessEnv = { ...process.env, CAM_UI_HEADLESS: "1", CAM_UI_USER_DATA_DIR: dir, XDG_CONFIG_HOME: dir };
  for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "CAM_UI_FAKE_ORIGIN", "CAM_UI_DEMO"]) delete env[key];
  if (origin) env.CAM_UI_FAKE_ORIGIN = origin;
  else env.CAM_UI_DEMO = "1";
  const app = spawn(createRequire(import.meta.url)("electron"), [
    resolve(__dirname, "../../out/main/index.js"), `--user-data-dir=${dir}`, "--remote-debugging-port=0",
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
    async function evaluate(expression: string) {
      socket.send(JSON.stringify({ id: ++id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
      const [event] = await once(socket, "message");
      const message = JSON.parse(event.data);
      if (message.id !== id || message.error || message.result.exceptionDetails) throw new Error("Renderer evaluation failed");
      return message.result.result.value as unknown;
    }
    await vi.waitFor(async () => expect(await evaluate("!!window.cam && !!document.querySelector('#root > *')")).toBe(true), wait);
    if (origin) {
      const { email, password, keyId, apiKey } = PLAIN;
      const fields = JSON.stringify({ email, password, keyId, apiKey });
      expect(await evaluate(`window.cam.execute("auth.login.start", {brand:"wyze",fields:${fields}}).then(r => r.ok)`)).toBe(true);
      expect(await evaluate('window.cam.execute("camera.import", {brand:"wyze"}).then(r => r.ok)')).toBe(true);
    }
    await run(evaluate);
  } finally {
    ws?.close();
    app.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
}

function panel(evaluate: (js: string) => Promise<unknown>) {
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

describe.skipIf(!enabled || process.platform !== "linux")("verified Camera controls", () => {
  beforeAll(() => {
    for (const script of ["streamd", "build"]) execFileSync("pnpm", [script], { cwd: resolve(__dirname, "../..") });
  }, 120_000);

  it("cancels and saves in demo, then reads the same value in Notifications", async () => {
    await openApp(null, async evaluate => {
      const { open, click, toggle, confirm, read, until } = panel(evaluate);
      await open("Driveway");
      for (const selector of ['[aria-label="Night vision for Driveway"]', '[aria-labelledby="control-spotlight"]',
        '[data-category="device"]', '[data-category="advanced"]', '[data-slot="camera-actions"]']) {
        await until(`!!document.querySelector('${selector}')`);
      }
      await read(true);
      await click(toggle);
      await confirm("Cancel");
      await until(`document.activeElement.matches('${toggle}')`);
      await read(true);
      await click(toggle);
      await confirm("Turn off notifications");
      await read(false);
      await click('[data-category="alerts"]');
      await until(`!!document.querySelector('[data-place="notifications"]')`);
      const summary = `document.querySelector('[data-place="event-alerts"] [role="status"]')?.textContent`;
      const manage = '[aria-label="Manage notifications"]';
      const person = '[aria-label="Notify about Person"]';
      const sound = '[aria-label="Notify about Sound"]';
      const button = (label: string) => `[...document.querySelectorAll("aside button")].find(b => b.innerText === "${label}")`;
      await read(false);
      await until(`${summary}?.includes("Notifications are off")`);
      await click(manage);
      await until(`!!document.querySelector('${person}[data-disabled][aria-checked="true"]')`);
      await evaluate(`${button("Back to Notifications")}.click()`);
      await read(false);
      await click(toggle);
      await read(true);
      await until(`${summary} === "Person, Package"`);
      await click(manage);
      await until(`!!document.querySelector('${person}:not([data-disabled])')`);
      await click(sound);
      await until(`${button("Save")}?.disabled === false`);
      await evaluate(`${button("Save")}.click()`);
      await until(`${button("Save")}?.disabled === true && !document.querySelector("aside").innerText.includes("Saving")`);
      await evaluate(`${button("Back to Notifications")}.click()`);
      await until(`${summary} === "Person, Package, Sound"`);
      await evaluate(`${button("Back to Camera settings")}.click()`);
      const motion = '[aria-labelledby="control-motionDetection"]';
      const readMotion = (on: boolean) =>
        until(`!!document.querySelector('${motion}[aria-checked="${on}"]:not([data-disabled])')`);
      await readMotion(true);
      await click('[data-category="detection"]');
      await until(`!!document.querySelector('[aria-label="Sound sensitivity"]')`);
      await readMotion(true);
      await click(motion);
      await confirm("Turn off motion detection");
      await readMotion(false);
      await evaluate(`${button("Back to Camera settings")}.click()`);
      await readMotion(false);
      await click('[data-category="alerts"]');
      await until(`${summary}?.startsWith("Sound") && ${summary}.includes("Motion alerts are paused")`);
      await click(manage);
      await until(`!!document.querySelector('${person}[data-disabled]') && !!document.querySelector('${sound}:not([data-disabled])[aria-checked="true"]')`);
      await evaluate(`${button("Back to Notifications")}.click()`);
      await until(`${summary}?.startsWith("Sound")`);
      await evaluate(`${button("Back to Camera settings")}.click()`);
      await readMotion(false);
      await click(motion);
      await readMotion(true);
      await click('[data-category="detection"]');
      await until(`!!document.querySelector('[aria-label="Sound sensitivity"]')`);
      await readMotion(true);
      await evaluate(`${button("Back to Camera settings")}.click()`);
      await read(true);
      await click('[data-category="alerts"]');
      await until(`${summary} === "Person, Package, Sound"`);
      await click(manage);
      await until(`!!document.querySelector('${person}:not([data-disabled])[aria-checked="true"]')`);
      await evaluate(`${button("Notifications")}.click()`);
      await read(true);
      await click(toggle);
      await confirm("Turn off notifications");
      await read(false);
      await until(`${summary}?.includes("Notifications are off")`);
    });
  }, 60_000);

  it("cancels and verifies alarm recognition separately from push, without replacing the player", async () => {
    await openApp(null, async evaluate => {
      const { open, click, read, until, confirm } = panel(evaluate);
      await open("Driveway");
      await read(true);
      const video = 'document.querySelector("[data-camera-video]")';
      await evaluate(`window.originalStream = ${video}.srcObject`);
      await click('[data-category="alerts"]');
      const smoke = '[aria-labelledby="control-smokeAlarm"]';
      const co = '[aria-labelledby="control-coAlarm"]';
      const on = (selector: string, enabled: boolean) =>
        until(`!!document.querySelector('${selector}[aria-checked="${enabled}"]:not([data-disabled])')`);
      await on(smoke, true);
      await click(smoke);
      await confirm("Cancel");
      await until(`document.activeElement.matches('${smoke}')`);
      await on(smoke, true);
      await click(smoke);
      await confirm("Stop listening");
      await on(smoke, false);
      await on(co, true);
      await read(true);
      await click(co);
      await confirm("Stop listening");
      await on(co, false);
      await click(smoke);
      await on(smoke, true);
      await on(co, false);
      await read(true);
      expect(await evaluate(`!!window.originalStream && window.originalStream === ${video}.srcObject`)).toBe(true);
    });
  }, 60_000);

  it("rejects a stale false baseline and retains a split motion draft across an unsuccessful refresh", async () => {
    const fake = await startFakeWyze(settingsFixtures());
    const { v4 } = SETTINGS_MAC;
    try {
      fake.settings.change(v4, { P1: "0" });
      await openApp(fake.origin, async evaluate => {
        const { open, click, toggle, read, until, confirm } = panel(evaluate);
        await open("Hallway");
        await read(false);
        const text = `document.querySelector('[data-slot="camera-controls"]').textContent`;
        fake.settings.change(v4, { P1: "1" });
        await click(toggle);
        await until(`${text}.includes("Changed elsewhere")`);
        expect(fake.count(PATHS.setProperty, v4, "P1")).toBe(0);
        await click('[aria-label="Refresh Notifications"]');
        await read(true);

        fake.settings.nextWrite(v4, "P1001", "refuse");
        await click('[aria-labelledby="control-motionDetection"]');
        await confirm("Turn off motion detection");
        await until(`${text}.includes("Could not verify")`);
        expect(fake.propertiesOf(v4)).toMatchObject({ P1047: "0", P1001: "1" });
        const refresh = '[aria-label="Refresh Motion detection"]';
        await click(refresh);
        await until(`!!document.querySelector('${refresh}:enabled') && ${text}.includes("Last confirmed On. Requested Off.")`);
        fake.settings.change(v4, { P1001: "0" });
        await click(refresh);
        await until(`!!document.querySelector('[aria-labelledby="control-motionDetection"][aria-checked="false"]')`);
        for (const pid of ["P1047", "P1001"]) expect(fake.count(PATHS.setProperty, v4, pid)).toBe(1);
      });
    } finally {
      await fake.close();
    }
  }, 100_000);

  it("verifies an ignored acknowledgement, refreshes without writing and isolates a late response", async () => {
    const fake = await startFakeWyze(settingsFixtures());
    const { v4, pan } = SETTINGS_MAC;
    try {
      await openApp(fake.origin, async evaluate => {
        const { open, click, toggle, confirm, read, until } = panel(evaluate);
        const writes = () => fake.count(PATHS.setProperty, v4, "P1");
        await open("Hallway");
        await read(true);
        await evaluate(`{
          const video = document.querySelector('[data-slot="camera-video-column"] video[data-camera-video]');
          void (window.playing = { video, frames: video.getVideoPlaybackQuality().totalVideoFrames, muted: video.muted, stream: video.srcObject });
        }`);
        await click(toggle);
        await confirm("Cancel");
        expect(writes()).toBe(0);
        fake.settings.nextWrite(v4, "P1", "ignore");
        await click(toggle);
        await confirm("Turn off notifications");
        await click('[data-category="alerts"]');
        await until(`document.querySelector('[data-slot="camera-controls"]')?.textContent.includes("Saving")`);
        expect(await evaluate(`document.querySelector('${toggle}[data-disabled]')?.getAttribute("aria-checked")`)).toBe("true");
        await until(`document.querySelector('[data-slot="camera-controls"]')?.textContent.includes("Current value On. Requested Off.")`);
        expect(fake.propertiesOf(v4).P1).toBe("1");
        expect(writes()).toBe(1);
        const reads = fake.count(PATHS.deviceInfo, v4);
        await click('[aria-label="Refresh Notifications"]');
        await read(true);
        expect(await evaluate(`document.querySelectorAll('aside [data-place="notifications"] [role="switch"]').length`)).toBe(1);
        expect(await evaluate(`!!document.querySelector('[data-place="alarm-sounds"], [aria-label="Manage notifications"]')`)).toBe(false);
        expect(fake.count(PATHS.deviceInfo, v4)).toBe(reads + 1);
        expect(writes()).toBe(1);
        expect(await evaluate(`(() => {
          const { video, frames, muted, stream } = window.playing;
          return video.isConnected && video.srcObject === stream && video.muted === muted &&
            video.getVideoPlaybackQuality().totalVideoFrames > frames;
        })()`)).toBe(true);

        const held = fake.settings.holdNext(v4, "P1");
        await click(toggle);
        await confirm("Turn off notifications");
        try {
          await vi.waitFor(() => expect(writes()).toBe(2), wait);
          await held.reached;
          await open("Nursery");
          await until(`!!document.querySelector('[data-category="pan"]')`);
          await read(true);
        } finally {
          held.release();
        }
        await vi.waitFor(() => expect(fake.count(PATHS.deviceInfo, v4)).toBeGreaterThan(reads + 2), wait);
        await read(true);
        expect(writes()).toBe(2);
        expect(fake.propertiesOf(v4).P1).toBe("0");
        expect(fake.count(PATHS.setProperty, pan)).toBe(0);
      });
    } finally {
      await fake.close();
    }
  }, 130_000);
});

// Share the same demo camera across the three real command surfaces.
it("UI, CLI and MCP respect the same Notifications baseline and confirmation", async () => {
  const backend = createDemoBackend();
  const ui = demoEngine({ backend });
  const server = createMcpServer(demoEngine({ backend, surface: "mcp" }), { watchMs: 0 });
  const client = new Client({ name: "settings-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const camera = DEMO_IDS.driveway;
    const alerts = { camera, group: "alerts", fresh: true };
    const off = { camera, expected: true, enabled: false };
    const read = "camera.settings.get";
    const write = "camera.notifications.set";
    const tool = "camera_notifications_set";
    const schema = (await client.listTools()).tools.find(t => t.name === tool)?.inputSchema;
    expect(schema?.properties).toMatchObject({ expected: { type: "boolean" } });
    expect((await client.callTool({ name: tool, arguments: off })).isError).toBe(true);
    expect(await runOk(read, alerts, ui)).toMatchObject({ fields: { notifications: { value: true } } });

    const host = { ...nodeHost({ demoBackend: () => backend }), env: {}, isTTY: false };
    const cli = async (command: string, params: unknown, ...extra: string[]) => {
      let output = "";
      const code = await runCli(["run", "--demo", command, "--params", JSON.stringify(params), "--format", "json", ...extra],
        { stdout: s => { output += s; }, stderr: s => { throw new Error(s); } }, host);
      expect(code).toBe(0);
      return JSON.parse(output).result;
    };
    expect(await cli(write, off, "--confirm")).toMatchObject({ value: false });
    expect((await client.callTool({ name: "camera_settings_get", arguments: alerts })).structuredContent)
      .toMatchObject({ fields: { notifications: { value: false } } });
    expect(await ui.execute(write, { ...off, confirm: true })).toMatchObject({
      ok: false, error: { detail: { setting: { state: "conflict", actual: false } } },
    });
    expect((await client.callTool({ name: tool, arguments: { camera, expected: false, enabled: true } })).structuredContent)
      .toMatchObject({ value: true });
    for (const snapshot of [await cli(read, alerts), await runOk(read, alerts, ui)]) {
      expect(snapshot).toMatchObject({ fields: { notifications: { value: true } } });
    }
  } finally {
    await client.close();
    await server.close();
  }
});
