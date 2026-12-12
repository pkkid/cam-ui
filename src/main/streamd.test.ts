import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { FAKE_STREAMD, seen } from "../../test/fake-streamd/server";
import { DEVICES, EXPECTATIONS, PLAIN } from "../../test/fake-wyze/fixtures";
import { type FakeWyze, startFakeWyze } from "../../test/fake-wyze/server";
import type { BrandSecrets } from "../core/backend";
import { createBrandBackends } from "../core/brands";
import { cameraId } from "../core/brands/wyze/cameras";
import { demoEngine, runOk } from "../core/commands/testkit";
import { createDemoBackend, createDemoStreams, DEMO_CLIPS, DEMO_IDS, type DemoBackend, type RealStreamServer } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import type { AppSettings, CameraPrefs, StreamStatus } from "../core/model";
import type { StreamCamera } from "../core/streams";
import {
  createStreamdHost,
  demoClipsDir,
  DEV_LOOPBACK_SIGNALING,
  fakeSource,
  findStreamd,
  keepQuality,
  MISSING_STREAMD,
  MISSING_STREAMD_LIVE,
  type StreamdHost,
  stopOnQuit,
  streamdPath,
} from "./streamd";

/** Gives a demo camera the `logo` capability, if its fixture does not already. */
const withLogo = (backend: DemoBackend, id: string): void => {
  const caps = backend.world.camera(id).camera.capabilities;
  if (!caps.includes("logo")) caps.push("logo");
};

const ROOT = path.resolve(__dirname, "../..");
/** The real binary, when this checkout has built it (pnpm streamd). */
const REAL = streamdPath({ packaged: false, resourcesPath: "", appPath: ROOT, platform: process.platform });
const hasReal = existsSync(REAL);

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const hosts: StreamdHost[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.stopAll()));
  for (const c of children.splice(0)) c.kill("SIGKILL");
});

/** A host whose "binary" is the fake stream server under node. */
const fakeHost = (extra: { parentPid?: number } = {}) => {
  const log = vi.fn();
  const host = createStreamdHost({
    command: process.execPath,
    log,
    client: { args: [FAKE_STREAMD, "--mode", "normal"], backoffMs: () => 20, ...extra },
  });
  hosts.push(host);
  return { host, log };
};

describe("streamd binary", () => {
  it("is resources/bin in a dev checkout and <resources>/bin when packaged", () => {
    expect(streamdPath({ packaged: false, resourcesPath: "/opt/Cam UI/resources", appPath: "/src/cam-ui", platform: "linux" })).toBe(
      path.join("/src/cam-ui", "resources", "bin", "cam-ui-streamd"),
    );
    expect(streamdPath({ packaged: true, resourcesPath: "/opt/Cam UI/resources", appPath: "/opt/Cam UI/resources/app.asar", platform: "darwin" })).toBe(
      path.join("/opt/Cam UI/resources", "bin", "cam-ui-streamd"),
    );
    expect(streamdPath({ packaged: true, resourcesPath: "C:/Cam UI/resources", appPath: "", platform: "win32" })).toBe(
      path.join("C:/Cam UI/resources", "bin", "cam-ui-streamd.exe"),
    );
  });

  it("finds the demo clips in test/fixtures/demo in a checkout and <resources>/demo when packaged", () => {
    expect(demoClipsDir({ packaged: false, resourcesPath: "", appPath: ROOT })).toBe(path.join(ROOT, "test", "fixtures", "demo"));
    expect(existsSync(path.join(demoClipsDir({ packaged: false, resourcesPath: "", appPath: ROOT }), "front-door.h264"))).toBe(true);
    expect(demoClipsDir({ packaged: true, resourcesPath: "/opt/Cam UI/resources", appPath: "" })).toBe(path.join("/opt/Cam UI/resources", "demo"));
  });

  it("is null when missing", () => {
    const inputs = { packaged: false, resourcesPath: "", appPath: "/src/cam-ui", platform: "linux" as const };
    expect(findStreamd(inputs, () => false)).toBeNull();
    expect(findStreamd(inputs, () => true)).toBe(streamdPath(inputs));
  });
});

describe("createStreamdHost", () => {
  it("starts the server on first need, not before, and sends demo cameras as demo: sources", async () => {
    const { host, log } = fakeHost();
    const backend = createDemoBackend();
    const streams = host.demoStreams(backend);
    const client = host.clients[0];
    expect(client?.process.status).toBe("idle");

    const all = await streams.status();
    expect(client?.process.status).toBe("running");
    // Live numbers come from the server (the fake reports 20 fps, 1920x1080).
    const live = all.filter((s) => s.state === "live");
    expect(live.length).toBeGreaterThan(0);
    for (const s of live) expect(s).toMatchObject({ fps: 20, width: 1920, height: 1080, route: "lan" });

    // Offline and off cameras are the world's to report, and never reach the server.
    const world = backend.world.fixtures().cameras;
    const streaming = world.filter((dc) => dc.camera.online && dc.camera.on).map((dc) => dc.camera.id);
    expect(streaming.length).toBeLessThan(world.length);
    const ep = await client!.process.ready();
    expect((await seen(ep)).cameras).toEqual(streaming);
    for (const dc of world.filter((dc) => !dc.camera.online)) expect(all.find((s) => s.camera === dc.camera.id)?.state).toBe("offline");
    expect(log).not.toHaveBeenCalled();
  });

  it("sends connect, restart and quality to the server, and resends the list on a world change", async () => {
    const { host } = fakeHost();
    const backend = createDemoBackend();
    const streams = host.demoStreams(backend);
    const dc = backend.world.fixtures().cameras.find((c) => c.camera.online && c.camera.on && c.camera.capabilities.includes("quality") && c.stream.sd);
    expect(dc).toBeDefined();
    const id = dc!.camera.id;
    expect(await streams.connect(id, "v=0\r\n")).toMatch(/^v=0/);
    await streams.restart(id);
    await streams.setQuality(id, "sd");
    expect((await streams.status(id))[0]).toMatchObject({ width: 640, height: 360 });
    const ep = await host.clients[0]!.process.ready();
    const calls = (await seen(ep)).requests.filter((r) => r.path.startsWith("/cameras/")).map((r) => `${r.method} ${r.path}`);
    const p = `/cameras/${encodeURIComponent(id)}`;
    expect(calls).toEqual([`POST ${p}/webrtc`, `POST ${p}/restart`, `POST ${p}/quality`]);

    // Turning the camera off drops it from the server's list.
    dc!.camera.on = false;
    expect((await streams.status(id))[0]?.state).toBe("off");
    expect((await seen(ep)).cameras).not.toContain(id);
  });

  it("sends camera.ptz.* through the host's wrappers to the server, for a source marked ptz=true", async () => {
    const { host } = fakeHost();
    const backend = createDemoBackend();
    const engine = demoEngine({ backend, streams: host.demoStreams(backend) });
    // The fake answers every pan with 501, so reaching it shows as its not_supported.
    const res = await engine.execute("camera.ptz.move", { camera: "Nursery", direction: "left" });
    expect(res).toMatchObject({ ok: false, error: { code: "not_supported" } });
    const ep = await host.clients[0]!.process.ready();
    const calls = (await seen(ep)).requests.filter((r) => r.path.endsWith("/ptz")).map((r) => `${r.method} ${r.path}`);
    expect(calls).toEqual([`POST /cameras/${encodeURIComponent(DEMO_IDS.nursery)}/ptz`]);
  });

  it("pans demo cameras without the binary (simulated, through logOnFirstUse)", async () => {
    const host = createStreamdHost({ command: null, log: () => {} });
    hosts.push(host);
    const backend = createDemoBackend();
    const engine = demoEngine({ backend, streams: host.demoStreams(backend) });
    expect(await engine.execute("camera.ptz.goto", { camera: "Nursery", pan: 30, tilt: 10 })).toMatchObject({ ok: true });
    expect(backend.extras(DEMO_IDS.nursery).ptz).toEqual({ pan: 30, tilt: 10 });
  });

  it("sends camera.logo.set through the host's wrappers to the server, for a source listing settings=logo", async () => {
    const { host } = fakeHost();
    const backend = createDemoBackend();
    withLogo(backend, DEMO_IDS.driveway);
    const engine = demoEngine({ backend, streams: host.demoStreams(backend) });
    expect(await engine.execute("camera.logo.set", { camera: "Driveway", enabled: false })).toMatchObject({ ok: true, result: { setting: "logo", value: false } });
    // Night vision is the demo backend's own write, not the session's: it never reaches the server.
    expect(await engine.execute("camera.night_vision.set", { camera: "Driveway", mode: "on" })).toMatchObject({ ok: true });
    const ep = await host.clients[0]!.process.ready();
    const s = await seen(ep);
    expect(s.requests.filter((r) => r.path.endsWith("/settings")).map((r) => `${r.method} ${r.path}`)).toEqual([`POST /cameras/${encodeURIComponent(DEMO_IDS.driveway)}/settings`]);
    expect(s.settings).toEqual([{ camera: DEMO_IDS.driveway, name: "logo", value: false }]);
    expect(backend.world.camera(DEMO_IDS.driveway).camera.settings.logo).toBe(false);
  });

  it("sets the logo on demo cameras without the binary (simulated, through logOnFirstUse)", async () => {
    const host = createStreamdHost({ command: null, log: () => {} });
    hosts.push(host);
    const backend = createDemoBackend();
    withLogo(backend, DEMO_IDS.driveway);
    const engine = demoEngine({ backend, streams: host.demoStreams(backend) });
    expect(await engine.execute("camera.logo.set", { camera: "Driveway", enabled: true })).toMatchObject({ ok: true });
    expect(backend.world.camera(DEMO_IDS.driveway).camera.settings.logo).toBe(true);
  });

  it("waits for a changed camera list to reach the server before a camera call", async () => {
    // slow-hello applies every stdin line 300ms late, as a busy server might.
    const host = createStreamdHost({ command: process.execPath, log: () => {}, client: { args: [FAKE_STREAMD, "--mode", "slow-hello"], backoffMs: () => 20 } });
    hosts.push(host);
    const backend = createDemoBackend();
    const streams = host.demoStreams(backend);
    const dc = backend.world.fixtures().cameras.find((c) => c.camera.online && c.camera.on)!;
    dc.camera.on = false;
    await streams.status();
    dc.camera.on = true;
    expect(await streams.connect(dc.camera.id, "v=0\r\n")).toMatch(/^v=0/);

    // Calls that arrive together share the wait: none reaches the server before the list does.
    dc.camera.on = false;
    await streams.status();
    dc.camera.on = true;
    const answers = await Promise.all([streams.connect(dc.camera.id, "v=0\r\n"), streams.restart(dc.camera.id), streams.connect(dc.camera.id, "v=0\r\n")]);
    expect(answers[0]).toMatch(/^v=0/);
    expect(answers[2]).toMatch(/^v=0/);
  });

  it("passes the demo clips folder as --clips", async () => {
    const clips = demoClipsDir({ packaged: false, resourcesPath: "", appPath: ROOT });
    const host = createStreamdHost({ command: process.execPath, clips, log: () => {}, client: { args: [FAKE_STREAMD, "--mode", "normal"], backoffMs: () => 20 } });
    hosts.push(host);
    await host.demoStreams(createDemoBackend()).status();
    const s = await seen(await host.clients[0]!.process.ready());
    expect(s.argv).toEqual(["--mode", "normal", "--clips", clips, "--parent-pid", String(process.pid)]);
  });

  it("passes this process as the parent and nothing secret in argv", async () => {
    const { host } = fakeHost();
    await host.demoStreams(createDemoBackend()).status();
    const s = await seen(await host.clients[0]!.process.ready());
    expect(s.argv.slice(-2)).toEqual(["--parent-pid", String(process.pid)]);
    expect(s.argv.join(" ")).not.toMatch(/demo:/);
  });

  it("falls back to simulated status with one log line when the binary is missing", async () => {
    const log = vi.fn();
    const host = createStreamdHost({ command: null, log });
    hosts.push(host);
    const streams = host.demoStreams(createDemoBackend());
    expect(host.clients).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
    const all = await streams.status();
    expect(all.some((s) => s.state === "live" && typeof s.fps === "number")).toBe(true);
    await streams.status();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(MISSING_STREAMD));
  });

  it("stopAll stops every server it started", async () => {
    const { host } = fakeHost();
    await host.demoStreams(createDemoBackend()).status();
    const pid = host.clients[0]!.process.pid as number;
    expect(alive(pid)).toBe(true);
    await host.stopAll();
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000, interval: 25 });
    expect(host.clients[0]?.process.status).toBe("closed");
  });
});

describe("liveStreams (live mode against the fake Wyze)", () => {
  let wyze: FakeWyze;
  afterEach(async () => {
    await wyze?.close();
  });

  const memory = (initial: Record<string, unknown> | null = null): BrandSecrets => {
    let data = initial;
    return {
      load: async () => data,
      save: async (d) => ((data = structuredClone(d)), "keychain"),
      clear: async () => {
        data = null;
      },
      storage: async () => "keychain",
    };
  };

  /** The live engine as src/main/index.ts builds it, on the fake Wyze and the fake stream server. */
  const ID_KEY = "00".repeat(32);
  const liveEngine = async (opts: { fakeSources?: boolean; clips?: string } = {}) => {
    wyze = await startFakeWyze();
    const log = vi.fn();
    const host = createStreamdHost({
      command: process.execPath,
      log,
      ...(opts.clips ? { clips: opts.clips } : {}),
      client: { args: [FAKE_STREAMD, "--mode", "normal"], backoffMs: () => 20 },
    });
    hosts.push(host);
    // An invented id key, so the expected camera ids are known.
    const secrets = memory({ idKey: ID_KEY });
    const backends = createBrandBackends(() => ({ secrets, fakeOrigin: wyze.origin }));
    const settings = memorySettings();
    const live = host.liveStreams(backends, { settings: () => settings.get(), ...(opts.fakeSources ? { fakeSources: true } : {}) });
    const engine = createEngine({ backends, streams: live, settings, onExecuted: async (r) => live.afterExecute(r.id) });
    const signIn = () => engine.execute("auth.login.start", { brand: "wyze", fields: { email: PLAIN.email, password: PLAIN.password, keyId: PLAIN.keyId, apiKey: PLAIN.apiKey } });
    return { host, engine, live, log, signIn };
  };

  const supported = EXPECTATIONS.filter((e) => e.supported).map((e) => cameraId(e.mac, ID_KEY));

  it("sends every supported camera's source on stdin only, after sign-in, and never anywhere else", async () => {
    const { host, engine, log, signIn } = await liveEngine();
    expect(await signIn()).toMatchObject({ ok: true, result: { state: "signed_in" } });
    // Nothing started yet: the server starts on the first stream call.
    expect(host.clients[0]?.process.status).toBe("idle");
    const status = await engine.execute<StreamStatus[]>("stream.status");
    expect(status.ok).toBe(true);
    const ep = await host.clients[0]!.process.ready();
    const s = await seen(ep);
    expect([...s.cameras].sort()).toEqual([...supported].sort());
    expect(s.argv.join(" ")).not.toMatch(/wyze:|enr=/);
    expect(s.secretInEnv).toBe(false);
    expect(JSON.stringify(status)).not.toMatch(/wyze:\/\/|enr=/);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/wyze:\/\/|enr=/);
    // The WebRTC-only camera never reaches the server and lists as unsupported.
    const webrtc = EXPECTATIONS.filter((e) => e.camera && !e.supported).map((e) => cameraId(e.mac, ID_KEY));
    expect(webrtc.length).toBeGreaterThan(0);
    const list = await engine.execute<{ id: string; state: string }[]>("camera.list");
    for (const id of webrtc) expect(list.ok && list.result.find((c) => c.id === id)?.state).toBe("unsupported");
    // Camera ids are opaque: no MAC in results, the ids streamd holds, or the log.
    const text = JSON.stringify([status, list, s.cameras, log.mock.calls]);
    for (const e of EXPECTATIONS) expect(text).not.toContain(e.mac);
  });

  it("resends the list after an import, stops the server on the last sign-out and starts a new one on the next sign-in", async () => {
    const { host, engine, signIn } = await liveEngine();
    await signIn();
    await engine.execute("stream.status");
    const ep = await host.clients[0]!.process.ready();
    // The list goes on stdin, which the server may apply after ready(): wait for it, not a fixed time.
    await vi.waitFor(async () => expect((await seen(ep)).cameras.length).toBe(supported.length), { timeout: 10_000, interval: 25 });

    // A camera that now needs WebRTC (no source) leaves the list on the next import.
    const gone = EXPECTATIONS.find((e) => e.supported)!;
    const device = wyze.devicesOf(PLAIN.email).find((d) => d.mac === gone.mac)!;
    device.product_model = "GW_BE1";
    expect((await engine.execute("camera.import")).ok).toBe(true);
    await vi.waitFor(
      async () => {
        const cameras = (await seen(ep)).cameras;
        expect(cameras).not.toContain(cameraId(gone.mac, ID_KEY));
        expect(cameras.length).toBe(supported.length - 1);
      },
      { timeout: 10_000, interval: 25 },
    );

    const client = host.clients[0]!;
    const pid = client.process.pid as number;
    expect(alive(pid)).toBe(true);
    expect((await engine.execute("auth.logout", { brand: "wyze" })).ok).toBe(true);
    // The OS can report a dead PID before Node handles the exit and stop() restores idle.
    await vi.waitFor(
      () => {
        expect(alive(pid)).toBe(false);
        expect(client.process.status).toBe("idle");
      },
      { timeout: 10_000, interval: 25 },
    );
    // The wall polling while signed out starts nothing.
    expect(await engine.execute("stream.status")).toMatchObject({ ok: true, result: [] });
    expect(client.process.pid).toBeUndefined();

    // Signing in again starts a new server that gets the sources on stdin.
    expect(await signIn()).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(client.process.status).toBe("running"), { timeout: 10_000, interval: 25 });
    const next = client.process.pid as number;
    expect(next).not.toBe(pid);
    const nextEp = await client.process.ready();
    await vi.waitFor(async () => expect((await seen(nextEp)).cameras.length).toBe(supported.length - 1), { timeout: 10_000, interval: 25 });
  });

  it("dev:fake plays the fake's cameras as demo clips with --clips", async () => {
    const clips = demoClipsDir({ packaged: false, resourcesPath: "", appPath: ROOT });
    const { host, engine, signIn } = await liveEngine({ fakeSources: true, clips });
    await signIn();
    const status = await engine.execute<StreamStatus[]>("stream.status");
    const off = cameraId(DEVICES.find(d => d.device_params?.power_switch === 2)!.mac, ID_KEY);
    expect(status.ok && status.result.find(s => s.camera === off)?.state).toBe("off");
    expect(status.ok && status.result.filter((x) => x.state === "live").length).toBe(supported.length - 1);
    const s = await seen(await host.clients[0]!.process.ready());
    expect(s.argv).toContain("--clips");
    // The fake's signaling URLs and the fake KVS peer are loopback: only this run passes the dev flag.
    expect(s.argv).toContain(DEV_LOOPBACK_SIGNALING);
    expect(fakeSource({ camera: "x", url: "wyze://192.0.2.1", path: "tutk" }, 0)).toBe(`demo:${Object.values(DEMO_CLIPS)[0]}`);
  });

  it("a live engine without the fake starts the server without the dev flag", async () => {
    const { host, signIn } = await liveEngine();
    await signIn();
    const s = await seen(await host.clients[0]!.process.ready());
    expect(s.argv).not.toContain(DEV_LOOPBACK_SIGNALING);
    expect(s.argv).not.toContain("--clips");
  });

  it("fakeSource leaves kvs: sources and loopback sources (the fake's unreachable camera) alone", () => {
    const kvs = `kvs:${JSON.stringify({ url: "ws://127.0.0.1:9/kvs/?X-Amz-ClientId=c", clientId: "c", ice: [], expires: "2026-12-09T18:30:00Z" })}`;
    expect(fakeSource({ camera: "x", url: kvs, path: "webrtc" }, 3)).toBe(kvs);
    const silent = "wyze://127.0.0.1:40000?uid=U&enr=e&mac=02AA00000002&model=WYZE_CAKP2JFUS&dtls=true";
    expect(fakeSource({ camera: "x", url: silent, path: "tutk" }, 1)).toBe(silent);
    // Any other address still plays a clip.
    expect(fakeSource({ camera: "x", url: "wyze://192.0.2.12?uid=U&dtls=true", path: "tutk" }, 1)).toBe(`demo:${Object.values(DEMO_CLIPS)[1]}`);
    expect(fakeSource({ camera: "x", url: "wyze://128.0.0.1?uid=U", path: "tutk" }, 0)).toBe(`demo:${Object.values(DEMO_CLIPS)[0]}`);
  });

  it("fakeSource keeps ptz=true, and only an exact ptz=true", () => {
    const first = `demo:${Object.values(DEMO_CLIPS)[0]}`;
    expect(fakeSource({ camera: "x", url: "wyze://192.0.2.1?uid=U&dtls=true&ptz=true", path: "tutk" }, 0)).toBe(`${first}?ptz=true`);
    expect(fakeSource({ camera: "x", url: "wyze://192.0.2.1?uid=U&ptz=1", path: "tutk" }, 0)).toBe(first);
    expect(fakeSource({ camera: "x", url: "wyze://192.0.2.1?uid=U&noptz=true", path: "tutk" }, 0)).toBe(first);
  });

  it("fakeSource keeps one settings= list as it is, beside ptz=true", () => {
    const first = `demo:${Object.values(DEMO_CLIPS)[0]}`;
    expect(fakeSource({ camera: "x", url: "wyze://192.0.2.1?uid=U&settings=night_vision,flip", path: "tutk" }, 0)).toBe(`${first}?settings=night_vision,flip`);
    expect(fakeSource({ camera: "x", url: "wyze://192.0.2.1?uid=U&ptz=true&settings=logo", path: "tutk" }, 0)).toBe(`${first}?ptz=true&settings=logo`);
    expect(fakeSource({ camera: "x", url: "wyze://192.0.2.1?uid=U&settings=flip&settings=logo", path: "tutk" }, 0)).toBe(first);
    expect(fakeSource({ camera: "x", url: "wyze://192.0.2.1?uid=U&settings=", path: "tutk" }, 0)).toBe(first);
  });

  it.skipIf(!hasReal)("dev:fake pans the fake's Pan camera to the real cam-ui-streamd's demo position", async () => {
    wyze = await startFakeWyze();
    const clips = demoClipsDir({ packaged: false, resourcesPath: "", appPath: ROOT });
    const host = createStreamdHost({ command: REAL, log: () => {}, clips });
    hosts.push(host);
    const secrets = memory({ idKey: ID_KEY });
    const backends = createBrandBackends(() => ({ secrets, fakeOrigin: wyze.origin }));
    const settings = memorySettings();
    const live = host.liveStreams(backends, { settings: () => settings.get(), fakeSources: true });
    const engine = createEngine({ backends, streams: live, settings, onExecuted: async (r) => live.afterExecute(r.id) });
    expect(await engine.execute("auth.login.start", { brand: "wyze", fields: { email: PLAIN.email, password: PLAIN.password, keyId: PLAIN.keyId, apiKey: PLAIN.apiKey } })).toMatchObject({ ok: true });
    expect(await engine.execute("stream.status")).toMatchObject({ ok: true });
    const ep = await host.clients[0]!.process.ready();
    const position = async (): Promise<unknown> => {
      const res = await ep.request({ method: "GET", path: "/status" });
      const body = (await res.json()) as { cameras: { id: string; ptz?: unknown }[] };
      return body.cameras.find((c) => c.id === nursery)?.ptz;
    };
    const nursery = cameraId(DEVICES.find((d) => d.product_model === "HL_PAN3")!.mac, ID_KEY);
    await vi.waitFor(async () => expect(await position()).toEqual({ pan: 0, tilt: 0 }), { timeout: 10_000, interval: 50 });
    expect(await engine.execute("camera.ptz.goto", { camera: nursery, pan: 30, tilt: 10 })).toMatchObject({ ok: true });
    expect(await position()).toEqual({ pan: 30, tilt: 10 });
    expect(await engine.execute("camera.ptz.home", { camera: nursery })).toMatchObject({ ok: true });
    expect(await position()).toEqual({ pan: 0, tilt: 0 });
  });

  it("without the binary: no video, one log line", async () => {
    const log = vi.fn();
    const host = createStreamdHost({ command: null, log });
    const live = host.liveStreams([]);
    expect(await live.status()).toEqual([]);
    await expect(live.connect("x", "v=0")).rejects.toMatchObject({ code: "stream_error" });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(MISSING_STREAMD_LIVE));
  });
});

describe("stopOnQuit", () => {
  const fakeApp = () => {
    let listener: ((e: { preventDefault(): void }) => void) | null = null;
    const app = {
      on: (_event: "will-quit", fn: (e: { preventDefault(): void }) => void) => {
        listener = fn;
      },
      quit: vi.fn(() => {
        listener?.({ preventDefault: () => {} });
      }),
    };
    const quit = () => {
      const e = { preventDefault: vi.fn() };
      listener?.(e);
      return e;
    };
    return { app, quit };
  };

  it("holds the quit until the server has stopped, then quits again", async () => {
    const { host } = fakeHost();
    await host.demoStreams(createDemoBackend()).status();
    const pid = host.clients[0]!.process.pid as number;
    const { app, quit } = fakeApp();
    stopOnQuit(app, host);
    const e = quit();
    expect(e.preventDefault).toHaveBeenCalled();
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalledTimes(1));
    expect(alive(pid)).toBe(false);
  });

  it("does not hold a quit when no server ever started", () => {
    const { host } = fakeHost();
    host.demoStreams(createDemoBackend());
    const { app, quit } = fakeApp();
    stopOnQuit(app, host);
    expect(quit().preventDefault).not.toHaveBeenCalled();
    expect(app.quit).not.toHaveBeenCalled();
  });
});

describe("a child that dies with the app", () => {
  /** A stand-in for the app: a process we can kill without stopStreamd ever running. */
  const fakeAppProcess = (): ChildProcess => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    children.push(child);
    return child;
  };

  const diesWithParent = async (host: StreamdHost) => {
    await host.demoStreams(createDemoBackend()).status();
    const pid = host.clients[0]!.process.pid as number;
    expect(alive(pid)).toBe(true);
    return pid;
  };

  it("the server exits when its parent pid disappears (fake)", async () => {
    const parent = fakeAppProcess();
    const { host } = fakeHost({ parentPid: parent.pid as number });
    const pid = await diesWithParent(host);
    parent.kill("SIGKILL");
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000, interval: 50 });
  });

  it.skipIf(!hasReal)("the real cam-ui-streamd exits when its parent pid disappears", async () => {
    const parent = fakeAppProcess();
    const host = createStreamdHost({ command: REAL, log: () => {}, client: { parentPid: parent.pid as number, backoffMs: () => 60_000 } });
    hosts.push(host);
    const pid = await diesWithParent(host);
    parent.kill("SIGKILL");
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000, interval: 100 });
  });

  it.skipIf(!hasReal)("demo status flows through the real cam-ui-streamd", async () => {
    const backend = createDemoBackend();
    const host = createStreamdHost({ command: REAL, log: () => {} });
    hosts.push(host);
    const all = await host.demoStreams(backend).status();
    const streaming = backend.world.fixtures().cameras.filter((dc) => dc.camera.online && dc.camera.on);
    // Before M2.4 the real server has no demo producer yet, so streaming cameras are connecting with no fps.
    for (const dc of streaming) {
      const s = all.find((x) => x.camera === dc.camera.id);
      expect(["connecting", "live"]).toContain(s?.state);
    }
    expect(host.clients[0]?.process.status).toBe("running");
  });
});

describe("demo cameras on the stream server's list", () => {
  /** A stand-in server that lists exactly what it was sent. */
  const stubServer = () => {
    const lists: StreamCamera[][] = [];
    let current: StreamCamera[] = [];
    const server: RealStreamServer = {
      setCameras: async (cameras) => {
        lists.push(cameras);
        current = cameras;
      },
      status: async () =>
        current.map((c) => ({ camera: c.id, state: "connecting" as const, path: c.path, route: null, codec: null, width: null, height: null, fps: null, kbps: null, viewers: 0, since: null, lastError: null })),
      connect: async () => "v=0\r\n",
      restart: async () => {},
      setQuality: async () => {},
    };
    return { server, lists, last: () => lists.at(-1) ?? [] };
  };
  const settingsWith = (cameras: Record<string, CameraPrefs>) => async () => ({ cameras }) as unknown as AppSettings;

  it("keepQuality passes pan and tilt through", async () => {
    const sent: unknown[] = [];
    const { server } = stubServer();
    const kept = keepQuality({ ...server, ptz: async (camera, action) => void sent.push([camera, action]) });
    await kept.ptz?.("cam-1", { kind: "ptz_home" });
    expect(sent).toEqual([["cam-1", { kind: "ptz_home" }]]);
    expect(keepQuality(server).ptz).toBeUndefined();
  });

  it("keepQuality passes settings through", async () => {
    const sent: unknown[] = [];
    const { server } = stubServer();
    const kept = keepQuality({ ...server, setting: async (camera, setting) => void sent.push([camera, setting]) });
    await kept.setting?.("cam-1", { name: "night_vision", value: "auto" });
    expect(sent).toEqual([["cam-1", { name: "night_vision", value: "auto" }]]);
    expect(keepQuality(server).setting).toBeUndefined();
  });

  it("sends each camera's saved path and quality, so a choice from an earlier process applies", async () => {
    const backend = createDemoBackend();
    const dc = backend.world.fixtures().cameras.find((c) => c.camera.online && c.camera.on)!;
    const { server, last } = stubServer();
    const streams = createDemoStreams(backend, { server, settings: settingsWith({ [dc.camera.id]: { path: "webrtc", quality: "sd" } }) });
    const all = await streams.status();
    expect(last().find((c) => c.id === dc.camera.id)).toMatchObject({ source: expect.stringMatching(/^demo:/), path: "webrtc", quality: "sd" });
    expect(all.find((s) => s.camera === dc.camera.id)).toMatchObject({ path: "webrtc", reason: "override" });
    // Cameras without saved prefs keep the world's path and quality.
    const other = backend.world.fixtures().cameras.find((c) => c.camera.online && c.camera.on && c.camera.id !== dc.camera.id)!;
    expect(last().find((c) => c.id === other.camera.id)).toMatchObject({ path: other.camera.path.override ?? other.stream.path, quality: other.stream.quality });
  });

  it("a quality set in this process wins over the setting saved before it", async () => {
    const backend = createDemoBackend();
    const dc = backend.world.fixtures().cameras.find((c) => c.camera.online && c.camera.on && c.camera.capabilities.includes("quality") && c.stream.sd)!;
    const { server, last } = stubServer();
    const settings = settingsWith({ [dc.camera.id]: { quality: "hd" } });
    const streams = createDemoStreams(backend, { server: keepQuality(server, settings), settings });
    await streams.setQuality(dc.camera.id, "sd");
    expect(last().find((c) => c.id === dc.camera.id)?.quality).toBe("sd");
  });

  it("keeps the wall's unsaved quality when a path change resends the list", async () => {
    const backend = createDemoBackend();
    const settings = memorySettings();
    const { server, lists, last } = stubServer();
    const streams = createDemoStreams(backend, { server: keepQuality(server, () => settings.get()), settings: () => settings.get() });
    const engine = demoEngine({ backend, settings, streams });
    const cams = backend.world.fixtures().cameras.filter((c) => c.camera.online && c.camera.on && c.camera.capabilities.includes("quality") && c.stream.sd);
    const [auto, other] = cams;
    expect(other).toBeDefined();
    await runOk("stream.status", {}, engine);
    // The wall's tile-size choice: not saved.
    expect(await runOk("stream.quality.set", { camera: auto!.camera.id, quality: "sd", save: false }, engine)).toEqual({ camera: auto!.camera.id, quality: "sd" });
    expect((await settings.get()).cameras[auto!.camera.id]?.quality).toBeUndefined();
    // The world forgets it, as a brand that only reports the saved quality would.
    auto!.stream.quality = "hd";
    // Another camera's path changes: the list goes out again.
    const before = lists.length;
    const path = other!.camera.path.offered?.find((p) => p !== (other!.camera.path.override ?? other!.stream.path)) ?? "webrtc";
    await runOk("stream.path.set", { camera: other!.camera.id, path }, engine);
    await runOk("stream.status", {}, engine);
    expect(lists.length).toBeGreaterThan(before);
    expect(last().find((c) => c.id === other!.camera.id)?.path).toBe(path);
    expect(last().find((c) => c.id === auto!.camera.id)?.quality).toBe("sd");
  });

  it("lets a quality saved later win over an unsaved one", async () => {
    const backend = createDemoBackend();
    const dc = backend.world.fixtures().cameras.find((c) => c.camera.online && c.camera.on && c.camera.capabilities.includes("quality") && c.stream.sd)!;
    let saved: Record<string, CameraPrefs> = {};
    const settings = async () => ({ cameras: saved }) as unknown as AppSettings;
    const { server, last } = stubServer();
    const host = keepQuality(server, settings);
    const streams = createDemoStreams(backend, { server: host, settings });
    await streams.setQuality(dc.camera.id, "sd");
    expect(last().find((c) => c.id === dc.camera.id)?.quality).toBe("sd");
    // HD is saved after the choice: the next list carries it.
    saved = { [dc.camera.id]: { quality: "hd" } };
    dc.stream.quality = "hd";
    await streams.status();
    expect(last().find((c) => c.id === dc.camera.id)?.quality).toBe("hd");
  });

  it("a saved path change resends the list", async () => {
    const backend = createDemoBackend();
    const dc = backend.world.fixtures().cameras.find((c) => c.camera.online && c.camera.on)!;
    const { server, lists } = stubServer();
    let saved: Record<string, CameraPrefs> = {};
    const streams = createDemoStreams(backend, { server, settings: async () => ({ cameras: saved }) as unknown as AppSettings });
    await streams.status();
    const before = lists.length;
    await streams.status();
    expect(lists.length).toBe(before);
    saved = { [dc.camera.id]: { path: (dc.camera.path.override ?? dc.stream.path) === "tutk" ? "webrtc" : "tutk" } };
    await streams.status();
    expect(lists.length).toBe(before + 1);
  });
});
