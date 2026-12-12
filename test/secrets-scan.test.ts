/**
 * M6: no signaling URL, KVS credential, client id or ICE credential reaches
 * a surface. One engine whose backend hands out a `kvs:` source with planted
 * values puts two cameras on the WebRTC path (a pin, and a fallback after
 * five TUTK failures), then every command a surface can call for them runs
 * through each surface that can be driven in-process: the window's IPC
 * handler (src/main/ipc.ts, with its event broadcast), the MCP server
 * (src/cli/mcp.ts over an in-memory transport) and the CLI's JSON and table
 * output (runCli). Results, errors, events, audit entries, the session's log
 * and console output are scanned for every planted value.
 *
 * Lives in test/ because it spans layers (core, cli, main), which src/core
 * must not import. The renderer leg's SDP
 * answer comes from streamd, so here it is the stub's; streamd's
 * TestKVSViewerAnswerLoopbackOnly (streamd/kvs_viewer_test.go) checks the
 * real answer for a camera on a `kvs:` source with ICE servers.
 *
 * Every value is invented; anything shaped like a credential is built at
 * run time so no literal looks like a real secret.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpServer } from "../src/cli/mcp";
import { type CliHost, nodeHost, runCli } from "../src/cli/index";
import { registerIpc } from "../src/main/ipc";
import { IPC } from "../src/shared/types";
import { accessControl } from "../src/core/access";
import { auditHook, memoryAudit } from "../src/core/audit";
import type { Backend } from "../src/core/backend";
import { createDemoBackend, DEMO_IDS } from "../src/core/demo";
import { createEngine, type Engine, memorySettings } from "../src/core/engine";
import { BackendError } from "../src/core/errors";
import type { CameraId, SettingsGroup, StreamPath, StreamStatus } from "../src/core/model";
import { createLiveStreams, type ListStreamServer } from "../src/core/session";
import type { StreamCamera } from "../src/core/streams";

// Planted values. Each is distinctive enough that finding it anywhere means it leaked.
const KEY_ID = ["AS", "IA"].join("") + "SCANTEST" + "QZ".repeat(4);
const SESSION_TOKEN = "IQoScan" + "scantoken".repeat(4);
const SIGNATURE = "cd".repeat(16) + "scansig";
const SIGNAL_HOST = "v-scan-4417.kinesisvideo.test.invalid";
const CLIENT_ID = "viewer-scan-" + "k".repeat(6);
const TURN_HOST = "turn-scan-4417.test.invalid";
const TURN_USER = "turnuser-scan-" + "u".repeat(6);
const TURN_PASS = "turnpass-scan-" + "p".repeat(6);
const AUTH_TOKEN = "authtok-scan-" + "a".repeat(8);
const ENR = "enr-scan-" + "e".repeat(8);
const SIGNAL_URL =
  `wss://${SIGNAL_HOST}/?X-Amz-Algorithm=AWS4-HMAC-SHA256` +
  `&X-Amz-Credential=${KEY_ID}%2F20261209%2Fus-east-1%2Fkinesisvideo%2Faws4_request` +
  `&X-Amz-Date=20261209T120000Z&X-Amz-Expires=300&X-Amz-Security-Token=${SESSION_TOKEN}` +
  `&X-Amz-Signature=${SIGNATURE}&X-Amz-ClientId=${CLIENT_ID}`;
/** The values and their distinctive pieces, plus the source's markers. */
const NEEDLES = [
  KEY_ID,
  "SCANTEST",
  SESSION_TOKEN,
  "scantoken",
  SIGNATURE,
  "scansig",
  SIGNAL_HOST,
  "4417",
  CLIENT_ID,
  "viewer-scan",
  TURN_HOST,
  TURN_USER,
  TURN_PASS,
  AUTH_TOKEN,
  ENR,
  "kvs:",
  "X-Amz",
  "wss://",
  "turn:",
  "stun:",
  "wyze://",
];

const PINNED = DEMO_IDS.frontDoor;
const FALLEN = DEMO_IDS.garage;
const CAMERAS = [PINNED, FALLEN];
const START = Date.parse("2026-12-09T12:00:00Z");

const kvsUrl = (expires: number) =>
  `kvs:${JSON.stringify({
    url: SIGNAL_URL,
    clientId: CLIENT_ID,
    ice: [
      { urls: [`stun:${TURN_HOST}:3478`] },
      { urls: [`turn:${TURN_HOST}:3478?transport=udp`, `turns:${TURN_HOST}:443`], username: TURN_USER, credential: TURN_PASS },
    ],
    authToken: AUTH_TOKEN,
    expires: new Date(expires).toISOString(),
  })}`;

/** What a failing brand might put in an error: every planted value. A surface must never show it. */
const LEAKY_MESSAGE = `get-streams failed for ${kvsUrl(START)}`;

/** The demo world, with every camera on TUTK (planted keys) and planted `kvs:` sources for WebRTC. */
function scanBackend(clock: () => number) {
  const demo = createDemoBackend();
  const state = { asked: [] as { camera: CameraId; path: StreamPath }[], fail: null as Error | null };
  const backend: Backend = {
    ...demo,
    sources: async () =>
      (await demo.sources()).map((s, i) => ({ camera: s.camera, url: `wyze://192.0.2.${10 + i}?uid=U${i}&enr=${ENR}&mac=M${i}&model=X`, path: "tutk" })),
    streamSource: async (camera, path) => {
      state.asked.push({ camera, path });
      if (state.fail) throw state.fail;
      return path === "webrtc" ? { camera, url: kvsUrl(clock() + 5 * 60_000), path } : null;
    },
  };
  return { backend, state };
}

/** A loopback-only answer, as streamd gives the window. */
const ANSWER = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\nc=IN IP4 0.0.0.0\r\na=candidate:1 1 udp 2130706431 127.0.0.1 50000 typ host\r\n";
const OFFER = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";

/** A stream server stub (as session.test.ts's) that keeps the lists it was sent and reports injected failures. */
function stubServer() {
  const lists: StreamCamera[][] = [];
  const errors = new Map<CameraId, { code: string; at: string }>();
  const state = { connectFails: false };
  const server: ListStreamServer = {
    setCameras: async (cameras) => void lists.push(cameras),
    stop: async () => {},
    status: async () =>
      (lists.at(-1) ?? []).map((c): StreamStatus => {
        const e = errors.get(c.id);
        return {
          camera: c.id,
          state: e ? "offline" : "live",
          path: c.path,
          route: e ? null : "relay",
          codec: null,
          width: null,
          height: null,
          fps: null,
          kbps: null,
          viewers: 0,
          since: null,
          lastError: e ? { code: e.code, message: "The stream failed.", at: e.at } : null,
        };
      }),
    connect: async () => {
      if (state.connectFails) throw new Error("The stream server did not answer.");
      return ANSWER;
    },
    restart: async () => {},
    revive: async () => {},
    setQuality: async () => {},
    ptz: async () => {},
    setting: async () => {},
  };
  const sent = (camera: CameraId) => lists.at(-1)?.find((c) => c.id === camera);
  return { server, lists, errors, state, sent };
}

/** Params for each camera command beyond `camera`. Anything else gets `{ camera }` and may fail; its error is scanned too. */
const EXTRA: Record<string, Record<string, unknown>> = {
  "camera.rename": { name: "Porch" },
  "camera.motion_detection.set": { enabled: true },
  "camera.notifications.set": { enabled: true },
  "camera.night_vision.set": { mode: "auto" },
  "camera.status_light.set": { enabled: true },
  "camera.flip.set": { flipped: false },
  "camera.logo.set": { enabled: false },
  "camera.spotlight.set": { on: false },
  "camera.floodlight.set": { on: false },
  "camera.ptz.move": { direction: "left", steps: 1 },
  "camera.ptz.goto": { pan: 0, tilt: 0 },
  "stream.connect": { offer: OFFER },
  "stream.quality.set": { quality: "sd" },
  "stream.path.set": { path: "webrtc" },
};
// Each group must actually return a typed snapshot on one eligible fixture.
// Also exercise a source pasted into the camera field on every surface.
const settingsCameras: Record<SettingsGroup, CameraId> = {
  alerts: PINNED, detection: PINNED, rules: PINNED, doorbell: PINNED, zone: PINNED,
  pan: DEMO_IDS.nursery, image: DEMO_IDS.driveway, lights: DEMO_IDS.driveway, storage: DEMO_IDS.driveway,
};
const settingsReads = [
  ...Object.entries(settingsCameras).map(([group, camera]) => ({ group, camera })),
  { group: "alerts", camera: SIGNAL_URL },
];

/** Params for each run of `info`: per camera when it takes one, else once. */
const argsFor = (info: { id: string; params: unknown }, extra: Record<string, unknown> = {}): Record<string, unknown>[] => {
  if (info.id === "camera.settings.get") return settingsReads;
  const props = (info.params as { properties?: Record<string, unknown> }).properties ?? {};
  if ("camera" in props) return CAMERAS.map((camera) => ({ camera, ...EXTRA[info.id] }));
  if ("cameras" in props) return [{ cameras: CAMERAS }];
  if ("event" in props) return [extra];
  return [{ ...EXTRA[info.id] }];
};
/** Write files (a picture or a clip); they carry no stream source and need a host for images. */
const SKIP = new Set(["camera.snapshot", "event.clip.save"]);

function setup() {
  let clock = START;
  const { backend, state } = scanBackend(() => clock);
  const stub = stubServer();
  const settings = memorySettings({ mcpAccess: "full", cliAccess: "full", allowImages: true });
  const logs: string[] = [];
  const live = createLiveStreams({ backends: [backend], server: stub.server, settings: () => settings.get(), clock: () => clock, log: (l) => logs.push(l), listWaitMs: 50 });
  const audit = memoryAudit();
  const toAudit = auditHook(audit);
  const events: unknown[] = [];
  const engines: Engine[] = [];
  const engineFor = (surface: "ui" | "cli" | "mcp") => {
    const access = surface === "ui" ? null : accessControl(settings, surface);
    const engine = createEngine({
      backends: [backend],
      streams: live,
      settings,
      surface,
      ...(access ? { authorize: access.authorize } : {}),
      onExecuted: async (record) => {
        live.afterExecute(record.id);
        await toAudit(record);
      },
      host: { version: "0.0.0-scan", demo: false },
    });
    engine.onEvent((e) => void events.push(e));
    engines.push(engine);
    return { engine, grant: access?.grant };
  };
  let at = 0;
  /** The stream server reports a new failure on `camera`. */
  const fail = (camera: CameraId, code: string) => stub.errors.set(camera, { code, at: new Date(START - 3600_000 + ++at * 1000).toISOString() });
  return { backend, state, stub, settings, live, logs, audit, events, engineFor, fail, tick: (ms: number) => void (clock += ms) };
}

/** Every planted value found in `text`. */
const found = (text: string) => NEEDLES.filter((n) => text.includes(n));

describe("signaling secrets never reach a surface", () => {
  const consoleOut: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    consoleOut.length = 0;
  });

  it("over IPC, MCP, the CLI, events, the audit and the logs, on a pinned and a fallen-back WebRTC camera", async () => {
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void consoleOut.push(a.map(String).join(" ")));
    const s = setup();
    const ui = s.engineFor("ui").engine;

    // The window: registerIpc's handler, every answer cloned as Electron does, and its event broadcast.
    const handlers = new Map<string, (e: { senderFrame: { url: string } }, ...a: unknown[]) => unknown>();
    const ipcOut: unknown[] = [];
    const withheld: string[] = [];
    registerIpc(
      { handle: (c, fn) => void handlers.set(c, fn as never), on: () => {}, removeHandler: () => {}, removeAllListeners: () => {} },
      { engine: ui, isAppUrl: () => true, broadcast: (_c, e) => void ipcOut.push(structuredClone(e)), setTitlebarColors: () => {}, onWithheld: (w, f) => void withheld.push(`${w} ${f}`) },
    );
    const execute = handlers.get(IPC.execute);
    if (!execute) throw new Error("no execute handler");
    const ipc = async (id: string, params: Record<string, unknown> = {}) => {
      const res = structuredClone(await execute({ senderFrame: { url: "file:///app/index.html" } }, id, params)) as { ok: boolean; result?: unknown };
      ipcOut.push({ id, res });
      await s.live.idle();
      return res;
    };
    const status = async (camera: CameraId) => ((await ipc("stream.status", { camera })).result as StreamStatus[])[0];

    // Pin one camera to WebRTC.
    await ipc("camera.list");
    expect((await ipc("stream.path.set", { camera: PINNED, path: "webrtc" })).ok).toBe(true);
    expect(await status(PINNED)).toMatchObject({ path: "webrtc", reason: "override" });

    // Fall the other back: five TUTK timeouts.
    for (let i = 0; i < 5; i++) {
      s.fail(FALLEN, "timeout");
      await status(FALLEN);
    }
    s.stub.errors.delete(FALLEN);
    expect(await status(FALLEN)).toMatchObject({ path: "webrtc", reason: "fallback" });

    // Not vacuous: the stream server (stdin, in the real host) did get both planted sources.
    for (const c of CAMERAS) expect(s.stub.sent(c)).toMatchObject({ path: "webrtc", source: expect.stringContaining(SIGNATURE) });
    expect(s.state.asked).toEqual(expect.arrayContaining([{ camera: PINNED, path: "webrtc" }, { camera: FALLEN, path: "webrtc" }]));

    // The renderer's answer: the stream server's SDP passed on as is (loopback only, nothing from the source). The SDP
    // is the stub's here; streamd's TestKVSViewerAnswerLoopbackOnly checks the real one.
    for (const c of CAMERAS) {
      const res = (await ipc("stream.connect", { camera: c, offer: OFFER })) as { ok: boolean; result: { answer: string } };
      expect(res.ok).toBe(true);
      const candidates = res.result.answer.split("\r\n").filter((l) => l.startsWith("a=candidate:"));
      expect(candidates.length).toBeGreaterThan(0);
      for (const l of candidates) expect(l.split(" ")[4]).toBe("127.0.0.1");
    }

    // Every command a surface can call for these cameras, plus the app and account queries.
    const commands = ui.commands().filter((c) => !SKIP.has(c.id) && c.effect !== "destructive");
    const listed = (await ipc("event.list", { cameras: CAMERAS, limit: 1 })) as { result: { id: string }[] };
    const event = { event: listed.result[0]?.id };
    expect(event.event).toBeTruthy();
    for (const c of commands.filter((c) => c.scope === "camera")) {
      for (const args of argsFor(c, event)) {
        const reply = await ipc(c.id, args);
        if (c.id === "camera.settings.get") expect(reply.ok, String(args.group)).toBe(args.camera !== SIGNAL_URL);
      }
    }
    for (const id of ["app.info", "app.settings.get", "app.audit.list", "account.get", "auth.status"]) await ipc(id);
    expect((await status(PINNED))?.path).toBe("webrtc");
    expect((await status(FALLEN))?.path).toBe("webrtc");

    // Failure paths, each scanned: an expired source and a refused one (each refreshed once), a brand that fails
    // with every planted value in its error, a source near expiry refreshed before a dial, a stream server that
    // does not answer.
    const asked = s.state.asked.length;
    s.fail(PINNED, "expired");
    await status(PINNED);
    s.fail(FALLEN, "auth");
    await status(FALLEN);
    expect(s.state.asked.length).toBe(asked + 2);
    s.state.fail = new Error(LEAKY_MESSAGE);
    s.fail(PINNED, "expired");
    await status(PINNED);
    await ipc("stream.restart", { camera: FALLEN });
    s.state.fail = new BackendError("brand_error", LEAKY_MESSAGE);
    s.tick(10 * 60_000);
    await ipc("stream.restart", { camera: PINNED });
    await ipc("stream.connect", { camera: PINNED, offer: OFFER });
    s.stub.state.connectFails = true;
    await ipc("stream.connect", { camera: FALLEN, offer: OFFER });
    s.stub.state.connectFails = false;
    s.state.fail = null;
    s.fail(FALLEN, "timeout");
    await ipc("stream.status");
    await ipc("stream.restart", { camera: FALLEN });
    await ipc("stream.path.set", { camera: PINNED, path: "relay" });
    await ipc("stream.connect", { camera: PINNED, offer: "" });
    expect(withheld).toEqual([]);

    // MCP: every exposed tool for these cameras, through the server's own handler.
    const mcp = s.engineFor("mcp");
    const server = createMcpServer(mcp.engine, { grant: mcp.grant, watchMs: 0 });
    const client = new Client({ name: "scan", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const mcpOut: unknown[] = [];
    try {
      const { tools } = await client.listTools();
      mcpOut.push(tools);
      const exposed = new Set(tools.map((t) => t.name));
      expect(exposed).toContain("stream_status");
      expect(exposed).toContain("camera_settings_get");
      for (const c of commands) {
        const name = c.id.replace(/\./g, "_");
        if (!exposed.has(name)) continue;
        for (const args of c.scope === "camera" ? argsFor(c, event) : [{}]) {
          const answer = await client.callTool({ name, arguments: args });
          if (c.id === "camera.settings.get") expect(!!answer.isError, String(args.group)).toBe(args.camera === SIGNAL_URL);
          mcpOut.push(answer);
        }
      }
      s.state.fail = new BackendError("brand_error", LEAKY_MESSAGE);
      mcpOut.push(await client.callTool({ name: "stream_restart", arguments: { camera: PINNED } }));
      s.state.fail = null;
    } finally {
      await client.close();
      await server.close();
    }
    await s.live.idle();

    // The CLI: JSON and table output, as `cam-ui run` prints them.
    const cli = s.engineFor("cli");
    const host: CliHost = { ...nodeHost(), env: {}, createEngine: () => cli };
    let cliOut = "";
    const io = { stdout: (t: string) => void (cliOut += t), stderr: (t: string) => void (cliOut += t) };
    for (const format of ["json", "table"]) {
      for (const params of settingsReads) {
        const code = await runCli(["--no-color", "--format", format, "run", "camera.settings.get", "--params", JSON.stringify(params)], io, host);
        expect(code === 0, params.group).toBe(params.camera !== SIGNAL_URL);
      }
      for (const id of ["camera.list", "stream.status"]) await runCli(["--no-color", "--format", format, "run", id], io, host);
      for (const camera of CAMERAS) {
        for (const [id, extra] of [["camera.get", {}], ["stream.status", {}], ["stream.restart", {}], ["stream.quality.set", { quality: "hd" }], ["stream.path.set", { path: "webrtc" }]] as const) {
          await runCli(["--no-color", "--format", format, "run", id, "--params", JSON.stringify({ camera, ...extra })], io, host);
        }
      }
    }
    s.state.fail = new BackendError("brand_error", LEAKY_MESSAGE);
    await runCli(["--format", "json", "run", "stream.restart", "--params", JSON.stringify({ camera: FALLEN })], io, host);
    s.state.fail = null;
    await s.live.idle();
    // Not vacuous: MCP and the CLI saw the cameras on WebRTC (the command loop pinned the fallen one too).
    const mcpStatus = mcpOut.flatMap((r) => ((r as { structuredContent?: { result?: unknown } }).structuredContent?.result ?? []) as unknown[]);
    expect(mcpStatus).toContainEqual(expect.objectContaining({ camera: FALLEN, path: "webrtc" }));
    expect(cliOut).toMatch(new RegExp(`"camera":"${FALLEN}","state":"\\w+","path":"webrtc"`));

    // The audit saw every run; nothing secret in it.
    expect(s.audit.entries.length).toBeGreaterThan(50);

    const scanned = {
      ipc: JSON.stringify(ipcOut),
      events: JSON.stringify(s.events),
      mcp: JSON.stringify(mcpOut),
      cli: cliOut,
      audit: JSON.stringify(s.audit.entries),
      log: s.logs.join("\n"),
      console: consoleOut.join("\n"),
    };
    const leaks = Object.fromEntries(Object.entries(scanned).map(([where, text]) => [where, found(text)]));
    expect(leaks).toEqual(Object.fromEntries(Object.keys(scanned).map((where) => [where, []])));
  });
});
