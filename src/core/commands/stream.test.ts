import { describe, expect, it } from "vitest";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { createDemoStreams, RECONNECT_MS, type RealStreamServer } from "../demo/streams";
import { memorySettings } from "../engine";
import { CAMERA_STATES, type CameraView, type StreamStatus } from "../model";
import { createLiveStreams, FALLBACK_AFTER } from "../session";
import { noStreams, type StreamCamera } from "../streams";
import { MAX_OFFER } from "./stream";
import { demoEngine, runErr, runOk } from "./testkit";

describe("stream.talk", () => {
  const params = { camera: DEMO_IDS.driveway, viewer: "9eb9c100-90d5-4ede-ac77-02f3086137a1" };
  it("opens and closes the demo speaker for the window only", async () => {
    const e = demoEngine();
    expect(await runOk("stream.talk.start", params, e)).toEqual({ codec: "aac", rate: 16000 });
    expect(await runOk("stream.talk.stop", params, e)).toBeNull();
    for (const id of ["stream.talk.start", "stream.talk.stop"]) {
      expect((await runErr(id, { ...params, viewer: "" }, e)).code).toBe("bad_params");
      expect((await runErr(id, { ...params, camera: DEMO_IDS.shed }, e)).code).toBe("not_supported");
      for (const surface of ["cli", "mcp"] as const) expect((await runErr(id, params, demoEngine({ surface }))).code).toBe("unknown_command");
    }
    expect((await runErr("stream.talk.start", { ...params, camera: DEMO_IDS.garage }, e)).code).toBe("camera_offline");
  });
});

describe("local playback during a cloud outage", () => {
  it("keeps known players responsive while the camera list refresh is blocked", async () => {
    const backend = createDemoBackend();
    let now = 1;
    const engine = demoEngine({ backend, clock: () => now, streams: { ...createDemoStreams(backend), connect: async () => "answer" } });
    await runOk("camera.list", {}, engine);
    now += 61_000;
    let release!: () => void;
    let started!: () => void;
    const waiting = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    backend.cameras = async () => {
      started();
      await gate;
      throw new Error("account service unreachable");
    };
    const refresh = engine.execute("camera.list");
    await waiting;
    const camera = DEMO_IDS.driveway;
    const local = Promise.all([
      engine.execute("stream.status"),
      engine.execute("stream.status", { camera }),
      engine.execute("stream.connect", { camera, offer: "offer" }),
      engine.execute("stream.restart", { camera, cached: true }),
      engine.execute("stream.quality.set", { camera, quality: "sd", save: false }),
    ]);
    try {
      // Even one slow account read must not stall all the local players.
      const answers = await Promise.race([local, new Promise<null>(resolve => setTimeout(() => resolve(null), 250))]);
      expect(answers?.every(r => r.ok)).toBe(true);
    } finally {
      release();
    }
    expect((await refresh).ok).toBe(false);
    expect((await engine.execute("stream.status")).ok).toBe(true);
    expect((await engine.execute("stream.status", {}, { fresh: true })).ok).toBe(false);
    expect((await engine.execute("stream.connect", { camera: "unknown", offer: "offer" })).ok).toBe(false);
  });

  it("keeps other local viewers available after a camera restart invalidates account data", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend, streams: { ...createDemoStreams(backend), connect: async () => "answer" } });
    await runOk("camera.list", {}, engine);
    await runOk("camera.restart", { camera: DEMO_IDS.driveway, confirm: true }, engine);
    backend.cameras = async () => { throw new Error("camera list unavailable"); };
    expect((await engine.execute("camera.list")).ok).toBe(false);
    const camera = DEMO_IDS.frontDoor;
    expect(await runOk("stream.connect", { camera, offer: "offer" }, engine)).toEqual({ answer: "answer" });
    expect(await runOk("stream.status", { camera }, engine)).toMatchObject([{ camera }]);
    await runOk("camera.ptz.goto", { camera: DEMO_IDS.nursery, pan: 30, tilt: 10 }, engine);
    const talk = { camera: DEMO_IDS.nursery, viewer: "9eb9c100-90d5-4ede-ac77-02f3086137a1" };
    await runOk("stream.talk.start", talk, engine);
    await runOk("stream.talk.stop", talk, engine);
    expect((await engine.execute("camera.get", { camera })).ok).toBe(false);
  });

  it("requires current power state after a camera is switched off", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend, streams: { ...noStreams, connect: async () => "answer" } });
    const camera = DEMO_IDS.driveway;
    await runOk("camera.list", {}, engine);
    await runOk("camera.off", { camera, confirm: true }, engine);
    backend.cameras = async () => { throw new Error("camera list unavailable"); };
    expect((await engine.execute("stream.connect", { camera, offer: "offer" })).ok).toBe(false);
  });

  it("forgets the previous camera list at sign out", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend, streams: { ...noStreams, connect: async () => "answer" } });
    await runOk("camera.list", {}, engine);
    await runOk("auth.logout", { brand: backend.brand }, engine);
    expect((await engine.execute("stream.connect", { camera: DEMO_IDS.driveway, offer: "offer" })).ok).toBe(false);
  });
});

describe("stream.status", () => {
  it("reports every demo camera's stream", async () => {
    const list = await runOk<StreamStatus[]>("stream.status");
    expect(list).toHaveLength(7);
    for (const s of list) expect(CAMERA_STATES).toContain(s.state);
    const by = Object.fromEntries(list.map((s) => [s.camera, s]));
    expect(by[DEMO_IDS.garage]?.state).toBe("offline");
    expect(by[DEMO_IDS.livingRoom]?.state).toBe("off");
    expect(by[DEMO_IDS.frontDoor]).toMatchObject({ state: "live", route: expect.any(String), fps: expect.any(Number) });
    for (const s of list) expect(JSON.stringify(s)).not.toMatch(/demo:\/\/|wyze:\/\/|rtsp:\/\//);
  });

  it("reports one camera by id or name, the video-only one included", async () => {
    const one = await runOk<StreamStatus[]>("stream.status", { camera: "driveway" });
    expect(one.map((s) => s.camera)).toEqual([DEMO_IDS.driveway]);
    const shed = await runOk<StreamStatus[]>("stream.status", { camera: DEMO_IDS.shed });
    expect(shed.map((s) => s.camera)).toEqual([DEMO_IDS.shed]);
  });

  it("follows the demo scenario", async () => {
    const list = await runOk<StreamStatus[]>("stream.status", {}, demoEngine({ backend: createDemoBackend({ scenario: "reconnecting" }) }));
    expect(list.find((s) => s.camera === DEMO_IDS.driveway)?.state).toBe("reconnecting");
    expect(await runOk("stream.status", {}, demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) }))).toEqual([]);
  });

  it("reports viewers as null when simulated, with no stream server to count them", async () => {
    const list = await runOk<StreamStatus[]>("stream.status");
    for (const s of list) expect(s.viewers, s.camera).toBeNull();
  });

  it("passes the stream server's viewers and kbps through", async () => {
    const backend = createDemoBackend();
    let cameras: string[] = [];
    const server: RealStreamServer = {
      ...noStreams,
      setCameras: async (list) => void (cameras = list.map((c) => c.id)),
      status: async () =>
        cameras.map((id) => ({
          camera: id, state: "live", path: "demo", route: null, codec: "h264", width: 1280, height: 720, fps: 15,
          kbps: id === DEMO_IDS.driveway ? 1034.2 : null, viewers: id === DEMO_IDS.driveway ? 2 : 0, since: null, lastError: null,
        })),
    };
    const list = await runOk<StreamStatus[]>("stream.status", {}, demoEngine({ backend, streams: createDemoStreams(backend, { server }) }));
    const by = Object.fromEntries(list.map((s) => [s.camera, s]));
    expect(by[DEMO_IDS.driveway]).toMatchObject({ state: "live", kbps: 1034.2, viewers: 2 });
    expect(by[DEMO_IDS.frontDoor]).toMatchObject({ state: "live", kbps: null, viewers: 0 });
    // Offline and off are the world's to say; the stream server has no viewers for them.
    expect(by[DEMO_IDS.garage]).toMatchObject({ state: "offline", viewers: 0 });
  });

  it("lists nothing before the stream server exists", async () => {
    expect(await runOk("stream.status", {}, demoEngine({ streams: noStreams }))).toEqual([]);
  });

  it("answers bad_params for an unknown camera or a bad param", async () => {
    expect((await runErr("stream.status", { camera: "Attic" })).code).toBe("bad_params");
    expect((await runErr("stream.status", { camera: 7 })).code).toBe("bad_params");
    expect((await runErr("stream.status", { path: "tutk" })).code).toBe("bad_params");
  });
});

describe("stream.status on the live engine: the fallback", () => {
  /** The live session over the demo backend, with a stream server whose failures the test injects. */
  function liveEngine(pin?: string) {
    const backend = createDemoBackend();
    const settings = memorySettings(pin ? { cameras: { [DEMO_IDS.frontDoor]: { path: pin } } } : {});
    let list: StreamCamera[] = [];
    const errors = new Map<string, { code: string; at: string }>();
    const restarts: string[] = [];
    const server: RealStreamServer = {
      ...noStreams,
      setCameras: async (cameras) => void (list = cameras),
      restart: async (camera) => void restarts.push(camera),
      status: async () =>
        list.map((c): StreamStatus => {
          const e = errors.get(c.id);
          return {
            camera: c.id, state: e ? "offline" : "live", path: c.path, route: null, codec: null, width: null, height: null,
            fps: null, kbps: null, viewers: 0, since: null, lastError: e ? { ...e, message: "The camera did not answer." } : null,
          };
        }),
    };
    const live = createLiveStreams({ backends: [backend], server, settings: () => settings.get(), listWaitMs: 20 });
    const engine = demoEngine({ backend, settings, streams: live });
    let n = 0;
    const fail = async () => {
      errors.set(DEMO_IDS.frontDoor, { code: "timeout", at: new Date(Date.UTC(2026, 11, 9, 12, 0, ++n)).toISOString() });
      await runOk("stream.status", {}, engine);
      await live.idle();
    };
    const front = async () => (await runOk<StreamStatus[]>("stream.status", { camera: DEMO_IDS.frontDoor }, engine))[0];
    return { engine, fail, front, errors, restarts, list: () => list };
  }

  it(`moves an unpinned camera to webrtc after ${FALLBACK_AFTER} failures and returns to LAN on Retry`, async () => {
    const { engine, fail, front, errors } = liveEngine();
    for (let i = 0; i < FALLBACK_AFTER - 1; i++) await fail();
    expect(await front()).toMatchObject({ path: "tutk", reason: "model" });
    await fail();
    errors.clear();
    expect(await front()).toMatchObject({ path: "webrtc", reason: "fallback", state: "live" });
    // Others are on their own path.
    const all = await runOk<StreamStatus[]>("stream.status", {}, engine);
    for (const s of all.filter((s) => s.camera !== DEMO_IDS.frontDoor && s.path !== null)) expect(s.reason, s.camera).toBe("model");
    await fail();
    expect(await runOk("stream.restart", { camera: "Front Door" }, engine)).toEqual({ camera: DEMO_IDS.frontDoor });
    errors.clear();
    expect(await front()).toMatchObject({ path: "tutk", reason: "model", state: "live" });
    for (const s of all) expect(JSON.stringify(s)).not.toMatch(/demo:\/\//);
  });

  it("never moves a pinned camera", async () => {
    const { fail, front, errors } = liveEngine("tutk");
    for (let i = 0; i < FALLBACK_AFTER + 2; i++) await fail();
    errors.clear();
    expect(await front()).toMatchObject({ path: "tutk", reason: "override" });
  });
});

describe("stream.connect", () => {
  it("is for the window only", async () => {
    const ids = demoEngine({ surface: "cli" })
      .commands()
      .map((c) => c.id);
    expect(ids).not.toContain("stream.connect");
  });

  it("hands the offer to the stream server and returns its answer", async () => {
    const seen: [string, string][] = [];
    const streams = { ...noStreams, connect: async (camera: string, offer: string) => (seen.push([camera, offer]), "v=0 answer") };
    expect(await runOk("stream.connect", { camera: "Driveway", offer: "v=0 offer" }, demoEngine({ streams }))).toEqual({ answer: "v=0 answer" });
    expect(seen).toEqual([[DEMO_IDS.driveway, "v=0 offer"]]);
  });

  it("passes the stream server's error through", async () => {
    // The demo has no video until the demo clips land: stream_error, never a throw.
    expect((await runErr("stream.connect", { camera: "Driveway", offer: "v=0" })).code).toBe("stream_error");
    expect((await runErr("stream.connect", { camera: "Garage", offer: "v=0" })).code).toBe("camera_offline");
  });

  it("passes the offer on unchanged, its closing CRLF included", async () => {
    const seen: string[] = [];
    const streams = { ...noStreams, connect: async (_camera: string, offer: string) => (seen.push(offer), "v=0 answer") };
    const offer = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
    await runOk("stream.connect", { camera: "Driveway", offer }, demoEngine({ streams }));
    expect(seen).toEqual([offer]);
  });

  it("answers bad_params for a missing, empty or huge offer", async () => {
    expect((await runErr("stream.connect", { camera: "Driveway" })).code).toBe("bad_params");
    expect((await runErr("stream.connect", { camera: "Driveway", offer: " " })).code).toBe("bad_params");
    expect((await runErr("stream.connect", { camera: "Driveway", offer: "x".repeat(MAX_OFFER + 1) })).code).toBe("bad_params");
    expect((await runErr("stream.connect", { camera: "Attic", offer: "v=0" })).code).toBe("bad_params");
  });
});

describe("stream.restart", () => {
  it("reconnects one camera's stream: connecting, then live again", async () => {
    let t = Date.parse("2026-12-04T12:00:00Z");
    const backend = createDemoBackend({ clock: () => t });
    const engine = demoEngine({ backend });
    expect(await runOk("stream.restart", { camera: "Driveway" }, engine)).toEqual({ camera: DEMO_IDS.driveway });
    expect((await runOk<StreamStatus[]>("stream.status", { camera: "Driveway" }, engine))[0]).toMatchObject({ state: "connecting", path: "tutk", reason: "model" });
    t += RECONNECT_MS + 1;
    expect((await runOk<StreamStatus[]>("stream.status", { camera: "Driveway" }, engine))[0]?.state).toBe("live");
  });

  it("works on the video-only camera and fails on an offline one", async () => {
    expect(await runOk("stream.restart", { camera: "Shed" })).toEqual({ camera: DEMO_IDS.shed });
    expect((await runErr("stream.restart", { camera: "Garage" })).code).toBe("camera_offline");
  });

  it("answers bad_params without a known camera", async () => {
    expect(await runOk("stream.restart", { camera: "Driveway", cached: true })).toEqual({ camera: DEMO_IDS.driveway });
    expect((await runErr("stream.restart", { camera: "Driveway", cached: "yes" })).code).toBe("bad_params");
    expect((await runErr("stream.restart", {})).code).toBe("bad_params");
    expect((await runErr("stream.restart", { camera: "Attic" })).code).toBe("bad_params");
  });
});

describe("stream.quality.set", () => {
  it("switches the stream to SD, which stream.status reports, and keeps it in settings", async () => {
    const settings = memorySettings();
    const engine = demoEngine({ settings });
    const hd = (await runOk<StreamStatus[]>("stream.status", { camera: "Driveway" }, engine))[0];
    expect(await runOk("stream.quality.set", { camera: "Driveway", quality: "sd" }, engine)).toEqual({ camera: DEMO_IDS.driveway, quality: "sd" });
    const sd = (await runOk<StreamStatus[]>("stream.status", { camera: "Driveway" }, engine))[0];
    expect(sd?.height).toBeLessThan(hd?.height ?? 0);
    expect((await settings.get()).cameras[DEMO_IDS.driveway]).toEqual({ quality: "sd" });
    await runOk("stream.quality.set", { camera: "Driveway", quality: "hd" }, engine);
    expect((await runOk<StreamStatus[]>("stream.status", { camera: "Driveway" }, engine))[0]?.height).toBe(hd?.height);
  });

  it("with save false switches the stream but saves nothing", async () => {
    const settings = memorySettings();
    const engine = demoEngine({ settings });
    const hd = (await runOk<StreamStatus[]>("stream.status", { camera: "Driveway" }, engine))[0];
    expect(await runOk("stream.quality.set", { camera: "Driveway", quality: "sd", save: false }, engine)).toEqual({ camera: DEMO_IDS.driveway, quality: "sd" });
    expect((await runOk<StreamStatus[]>("stream.status", { camera: "Driveway" }, engine))[0]?.height).toBeLessThan(hd?.height ?? 0);
    expect((await settings.get()).cameras).toEqual({});
    expect((await runErr("stream.quality.set", { camera: "Driveway", quality: "sd", save: "no" })).code).toBe("bad_params");
  });

  it("with save false leaves a saved quality alone", async () => {
    const settings = memorySettings({ cameras: { [DEMO_IDS.driveway]: { quality: "hd" } } });
    const engine = demoEngine({ settings });
    const before = (await runOk<StreamStatus[]>("stream.status", { camera: "Driveway" }, engine))[0]?.height;
    expect(await runOk("stream.quality.set", { camera: "Driveway", quality: "sd", save: false }, engine)).toEqual({ camera: DEMO_IDS.driveway, quality: "hd" });
    expect((await runOk<StreamStatus[]>("stream.status", { camera: "Driveway" }, engine))[0]?.height).toBe(before);
    expect((await settings.get()).cameras[DEMO_IDS.driveway]).toEqual({ quality: "hd" });
  });

  it("keeps the camera's other prefs", async () => {
    const settings = memorySettings({ groups: ["Outside"], cameras: { [DEMO_IDS.driveway]: { group: "Outside", path: "webrtc" } } });
    await runOk("stream.quality.set", { camera: "Driveway", quality: "sd" }, demoEngine({ settings }));
    expect((await settings.get()).cameras[DEMO_IDS.driveway]).toEqual({ group: "Outside", path: "webrtc", quality: "sd" });
  });

  it("answers not_supported on the video-only camera, saving nothing", async () => {
    const settings = memorySettings();
    const err = await runErr("stream.quality.set", { camera: "Shed", quality: "sd" }, demoEngine({ settings }));
    expect(err).toMatchObject({ code: "not_supported", detail: { capability: "quality" } });
    expect((await settings.get()).cameras).toEqual({});
  });

  it("saves nothing when the stream server refuses", async () => {
    const settings = memorySettings();
    expect((await runErr("stream.quality.set", { camera: "Garage", quality: "sd" }, demoEngine({ settings }))).code).toBe("camera_offline");
    expect((await settings.get()).cameras).toEqual({});
  });

  it("answers bad_params for a bad quality or camera", async () => {
    expect((await runErr("stream.quality.set", { camera: "Driveway", quality: "4k" })).code).toBe("bad_params");
    expect((await runErr("stream.quality.set", { camera: "Driveway" })).code).toBe("bad_params");
    expect((await runErr("stream.quality.set", { camera: "Attic", quality: "sd" })).code).toBe("bad_params");
  });
});

describe("stream.path.set", () => {
  it("pins a path the brand offers, which camera.get shows, and auto clears it", async () => {
    const settings = memorySettings();
    const engine = demoEngine({ settings });
    expect(await runOk("stream.path.set", { camera: "Driveway", path: "WebRTC" }, engine)).toEqual({ camera: DEMO_IDS.driveway, path: "webrtc" });
    expect((await settings.get()).cameras[DEMO_IDS.driveway]?.path).toBe("webrtc");
    expect((await runOk<CameraView>("camera.get", { camera: "Driveway" }, engine)).path.override).toBe("webrtc");
    expect(await runOk("stream.path.set", { camera: "Driveway", path: "auto" }, engine)).toEqual({ camera: DEMO_IDS.driveway, path: null });
    expect((await runOk<CameraView>("camera.get", { camera: "Driveway" }, engine)).path.override).toBeNull();
  });

  it("answers bad_params for a path the brand does not offer, saving nothing", async () => {
    const settings = memorySettings();
    const err = await runErr("stream.path.set", { camera: "Driveway", path: "rtsp" }, demoEngine({ settings }));
    expect(err.code).toBe("bad_params");
    expect(err.message).toContain("auto, tutk, webrtc");
    expect((await settings.get()).cameras).toEqual({});
    expect((await runErr("stream.path.set", { camera: "Driveway", path: "" })).code).toBe("bad_params");
    expect((await runErr("stream.path.set", { camera: "Driveway" })).code).toBe("bad_params");
    expect((await runErr("stream.path.set", { camera: "Attic", path: "auto" })).code).toBe("bad_params");
  });

  it("lists the paths a camera offers in camera.list", async () => {
    const list = await runOk<CameraView[]>("camera.list");
    expect(list.find((c) => c.id === DEMO_IDS.driveway)?.path.offered).toEqual(["tutk", "webrtc"]);
    expect(list.find((c) => c.id === DEMO_IDS.shed)?.path.offered).toEqual([]);
  });

  it("answers not_supported on the video-only camera", async () => {
    expect(await runErr("stream.path.set", { camera: "Shed", path: "auto" })).toMatchObject({ code: "not_supported", detail: { capability: "stream_path" } });
  });
});
