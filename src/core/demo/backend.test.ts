import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CAPABILITY_METHODS, missingMethods } from "../backend";
import { demoEngine, runErr, runOk } from "../commands/testkit";
import type * as M from "../model";
import { CAMERA_STATES, CAPABILITIES } from "../model";
import { cameraParam, defineCommand } from "../spec";
import { ACTION_CAPABILITY, createDemoBackend, type DemoBackend, demoEventClip, isDemoBackend, LIVE_EVENT_MS, PROPERTY_CAPABILITY, RESTART_MS, SIREN_MS } from "./backend";
import { createFixtures, DEMO_IDS, EVENT_DAYS } from "./fixtures";
import { SCENARIO_NAMES } from "./scenario";
import { SCENE_IDS, sceneDataUrl, sceneSvg } from "./scenes";
import { createDemoStreams, RECONNECT_MS } from "./streams";

// Friday Dec 4 2026, 4:42 PM UTC, as in the mockups.
const NOW = Date.parse("2026-12-04T16:42:07Z");
const MIN = 60_000;

/** A demo backend and stream server on a clock the test moves. */
/** The committed demo clips (test/fixtures/demo). */
const DEMO_CLIPS_DIR = path.join(import.meta.dirname, "..", "..", "..", "test", "fixtures", "demo");

function world(opts: Parameters<typeof createDemoBackend>[0] = {}) {
  let t = NOW;
  const backend = createDemoBackend({ clock: () => t, ...opts });
  const streams = createDemoStreams(backend);
  return {
    backend,
    streams,
    advance: (ms: number) => {
      t += ms;
    },
    cam: async (id: string) => (await backend.cameras()).find((c) => c.id === id) as M.Camera,
    state: async (id: string) => (await streams.status(id))[0]?.state,
  };
}

const errorOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    return (err as { code?: string }).code;
  }
  throw new Error("expected a failure");
};

/** A valid value for each property write. */
const PROPERTY_VALUES: Record<M.CameraProperty, unknown> = {
  name: "Renamed",
  power: true,
  motion_detection: true,
  notifications: true,
  smoke_alarm: true,
  co_alarm: true,
  night_vision: "auto",
  status_light: true,
  flip: false,
  spotlight: true,
  floodlight: true,
  ptz_tracking: true,
};

const ACTIONS: M.CameraAction[] = [
  { kind: "restart" },
  { kind: "siren", on: true },
  { kind: "firmware_update" },
  { kind: "ptz_move", direction: "left", steps: 1 },
  { kind: "ptz_goto", pan: 10, tilt: 5 },
  { kind: "ptz_home" },
  { kind: "ptz_preset", preset: "Door" },
];

describe("demo fixtures", () => {
  it("are deterministic for a clock and seed", () => {
    expect(createFixtures(NOW, 7)).toEqual(createFixtures(NOW, 7));
  });

  it("is a demo Backend that implements every capability it declares", () => {
    const b = createDemoBackend();
    expect(isDemoBackend(b)).toBe(true);
    expect(b.brand).toBe("demo");
    expect([...b.capabilities].sort()).toEqual([...CAPABILITIES].sort());
    expect(missingMethods(b)).toEqual([]);
  });

  it("lists the seven cameras from backends.md with the brand and model they imitate", async () => {
    const { backend, streams } = world();
    const cams = await backend.cameras();
    const status = await streams.status();
    expect(cams.map((c, i) => [c.name, c.brand, c.modelName, status[i]?.path, status[i]?.state])).toEqual([
      ["Front door", "wyze", "Video Doorbell v2", "tutk", "live"],
      ["Driveway", "wyze", "Cam v4", "webrtc", "live"],
      ["Backyard", "wyze", "Cam v3", "tutk", "live"],
      ["Nursery", "wyze", "Cam Pan v3", "tutk", "live"],
      ["Garage", "wyze", "Cam v3 Pro", "tutk", "offline"],
      ["Living room", "wyze", "Cam OG", "webrtc", "off"],
      ["Shed", "rtsp", "Generic RTSP", "rtsp", "live"],
    ]);
    expect(status.find((s) => s.camera === DEMO_IDS.driveway)).toMatchObject({ reason: "fallback", route: "lan" });
    expect(cams.find((c) => c.id === DEMO_IDS.backyard)?.settings.nightVision).toBe("on");
    expect(cams.find((c) => c.id === DEMO_IDS.nursery)?.capabilities).toEqual(expect.arrayContaining(["ptz", "ptz_presets", "ptz_tracking"]));
  });

  it("uses no real names, MACs or IPs", async () => {
    const { backend } = world();
    for (const c of await backend.cameras()) {
      expect(c.id, c.name).toMatch(/^(wyze:02DE[0-9A-F]{8}|rtsp:[a-z]+)$/);
      if (c.lanIp) expect(c.lanIp, c.name).toMatch(/^192\.0\.2\.\d{1,3}$/);
    }
    expect(backend.account().email).toMatch(/@example\.com$/);
    for (const s of await backend.sources()) expect(s.url).toMatch(/^demo:\/\/[a-z]+$/);
  });

  it("only uses capabilities the backend declares, and reports a setting exactly when the camera has its capability", async () => {
    const { backend } = world();
    const pairs: [keyof M.Camera["settings"], M.Capability][] = [
      ["motionDetection", "motion_detection"],
      ["notifications", "notifications"],
      ["nightVision", "night_vision"],
      ["statusLight", "status_light"],
      ["flipped", "flip"],
      ["spotlight", "spotlight"],
      ["floodlight", "floodlight"],
    ];
    for (const c of await backend.cameras()) {
      expect(c.capabilities.filter((cap) => !backend.capabilities.includes(cap)), c.name).toEqual([]);
      expect(new Set(c.capabilities).size, c.name).toBe(c.capabilities.length);
      for (const [field, cap] of pairs) expect(c.settings[field] === null, `${c.name} ${field}`).toBe(!c.capabilities.includes(cap));
      const ex = backend.extras(c.id);
      const has = (cap: M.Capability) => c.capabilities.includes(cap);
      expect(ex.ptz === null, `${c.name} ptz`).toBe(!has("ptz"));
      expect(ex.tracking === null, `${c.name} tracking`).toBe(!has("ptz_tracking"));
      expect(ex.presets.length > 0, `${c.name} presets`).toBe(has("ptz_presets"));
      expect(ex.sd === null, `${c.name} sd`).toBe(!has("sd_card"));
      expect(ex.latestFirmware === null, `${c.name} firmware`).toBe(!has("firmware"));
      expect(c.firmware === null, `${c.name} firmware`).toBe(!has("firmware"));
    }
  });

  it("keeps a camera without each capability in every scenario that has cameras", async () => {
    for (const name of SCENARIO_NAMES) {
      const backend = createDemoBackend({ scenario: name, slowMs: 0 });
      if (name === "signed_out") await backend.login({ email: "demo@example.com" });
      const cams = await backend.cameras();
      if (name === "empty") {
        expect(cams).toEqual([]);
        continue;
      }
      for (const cap of CAPABILITIES) expect(cams.some((c) => !c.capabilities.includes(cap)), `${name} ${cap}`).toBe(true);
    }
  });

  it("gives every capability at least one demo camera, and keeps the Shed video only", async () => {
    const { backend } = world();
    const cams = await backend.cameras();
    const used = new Set(cams.flatMap((c) => c.capabilities));
    expect(CAPABILITIES.filter((c) => !used.has(c))).toEqual([]);
    expect(cams.find((c) => c.id === DEMO_IDS.shed)?.capabilities).toEqual([]);
  });
});

describe("capabilities match the methods each camera uses", () => {
  it("every property write works with its capability and answers not_supported without it", async () => {
    for (const [prop, cap] of Object.entries(PROPERTY_CAPABILITY) as [M.CameraProperty, M.Capability][]) {
      expect(CAPABILITY_METHODS[cap], prop).toBe("setProperty");
      const { backend } = world({ scenario: "all_live" });
      for (const c of await backend.cameras()) {
        const write = backend.setProperty?.(c.id, prop, PROPERTY_VALUES[prop]);
        if (c.capabilities.includes(cap)) await expect(write, `${c.name} ${prop}`).resolves.toBeUndefined();
        else expect(await errorOf(write as Promise<void>), `${c.name} ${prop}`).toBe("not_supported");
      }
    }
  });

  it("every action works with its capability and answers not_supported without it", async () => {
    for (const action of ACTIONS) {
      const cap = ACTION_CAPABILITY[action.kind];
      // Pan and tilt goes through the stream server (`StreamServer.ptz`); the demo's runAction is only its simulated fallback.
      expect(CAPABILITY_METHODS[cap], action.kind).toBe(cap === "ptz" ? null : "runAction");
      const { backend } = world({ scenario: "all_live" });
      for (const c of await backend.cameras()) {
        const run = backend.runAction?.(c.id, action);
        if (c.capabilities.includes(cap)) await expect(run, `${c.name} ${action.kind}`).resolves.toBeUndefined();
        else expect(await errorOf(run as Promise<void>), `${c.name} ${action.kind}`).toBe("not_supported");
      }
    }
  });

  it("lists events only for cameras with events, and the stream server's quality only for cameras with quality", async () => {
    const { backend, streams } = world({ scenario: "all_live" });
    const cams = await backend.cameras();
    const events = (await backend.events?.({})) ?? [];
    for (const c of cams) {
      const mine = events.filter((e) => e.camera === c.id);
      expect(mine.length > 0, c.name).toBe(c.capabilities.includes("events"));
      const set = streams.setQuality(c.id, "sd");
      if (c.capabilities.includes("quality")) await expect(set, c.name).resolves.toBeUndefined();
      else expect(await errorOf(set), c.name).toBe("not_supported");
    }
  });

  it("answers not_supported through engine.execute for the video-only camera", async () => {
    const siren = defineCommand({
      id: "test.siren",
      label: "Siren",
      params: z.object({ camera: cameraParam }),
      effect: "disruptive",
      scope: "camera",
      needs: "siren",
      run: async () => null,
    });
    const list = defineCommand({ id: "test.cameras", label: "Cameras", params: z.object({}), effect: "query", scope: "app", run: async (ctx) => (await ctx.cameras()).map((c) => c.name) });
    const engine = demoEngine({ commands: [siren, list] });
    expect(await runOk("test.cameras", {}, engine)).toHaveLength(7);
    expect((await runErr("test.siren", { camera: "Shed" }, engine)).code).toBe("not_supported");
    expect((await runErr("test.siren", { camera: "Nursery" }, engine)).code).toBe("needs_confirm");
  });

  it("shares one world between the testkit's demo backend and stream server", async () => {
    const off = defineCommand({
      id: "test.off",
      label: "Off",
      params: z.object({ camera: cameraParam }),
      effect: "write",
      scope: "camera",
      needs: "power",
      run: async (ctx) => {
        const cam = ctx.camera as M.Camera;
        await (await ctx.backendFor(cam.id)).setProperty?.(cam.id, "power", false);
        return (await ctx.streams.status(cam.id))[0]?.state;
      },
    });
    expect(await runOk("test.off", { camera: "Nursery" }, demoEngine({ commands: [off] }))).toBe("off");
  });
});

describe("cameras and stream status agree", () => {
  for (const name of SCENARIO_NAMES) {
    it(`in the ${name} scenario`, async () => {
      const { backend, streams } = world({ scenario: name, slowMs: 0 });
      const signedIn = (await backend.status()).signedIn;
      if (!signedIn) {
        expect(await errorOf(backend.cameras())).toBe("not_signed_in");
        return;
      }
      const cams = await backend.cameras();
      const status = await streams.status();
      expect(status.map((s) => s.camera)).toEqual(cams.map((c) => c.id));
      for (const [i, c] of cams.entries()) {
        const s = status[i] as M.StreamStatus;
        expect(CAMERA_STATES).toContain(s.state);
        const expected = !c.online ? "offline" : !c.on ? "off" : s.state;
        expect(s.state, c.name).toBe(expected);
        const playing = s.state === "live";
        for (const field of ["route", "codec", "width", "height", "fps", "kbps"] as const) expect(s[field] === null, `${c.name} ${field}`).toBe(!playing);
        if (playing) {
          expect(s.fps).toBeGreaterThan(5);
          expect(s.kbps).toBeGreaterThan(100);
        }
        expect(s.since).not.toBeNull();
      }
      const counts = Object.fromEntries(CAMERA_STATES.map((st) => [st, status.filter((s) => s.state === st).length]));
      const expected: Record<string, Partial<Record<M.CameraState, number>>> = {
        default: { live: 5, offline: 1, off: 1 },
        all_live: { live: 7 },
        reconnecting: { live: 4, reconnecting: 1, offline: 1, off: 1 },
        states: { live: 1, reconnecting: 1, connecting: 1, needs_cloud: 1, offline: 1, off: 1, unsupported: 1 },
        empty: {},
        slow: { live: 5, offline: 1, off: 1 },
      };
      expect(Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0))).toEqual(expected[name]);
    });
  }

  it("each camera's thumbnail time is its latest event, and nothing is recorded while offline or off", async () => {
    const { backend, streams } = world();
    const cams = await backend.cameras();
    const events = (await backend.events?.({})) ?? [];
    const status = await streams.status();
    expect(events.length).toBeGreaterThan(40);
    expect(events.at(-1)?.at.localeCompare(new Date(NOW - EVENT_DAYS * 24 * 60 * MIN).toISOString())).toBeGreaterThanOrEqual(0);
    for (const c of cams) {
      const mine = events.filter((e) => e.camera === c.id);
      expect(c.thumbnailAt, c.name).toBe(mine[0]?.at ?? null);
      const s = status.find((x) => x.camera === c.id) as M.StreamStatus;
      if (s.state === "offline" || s.state === "off") for (const e of mine) expect(e.at < (s.since as string), c.name).toBe(true);
    }
    const sorted = [...events].sort((a, b) => b.at.localeCompare(a.at));
    expect(events.map((e) => e.at)).toEqual(sorted.map((e) => e.at));
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
  });
});

describe("writes apply to the fixtures", () => {
  it("turning a camera off and on shows in stream status", async () => {
    const w = world();
    await w.backend.setProperty?.(DEMO_IDS.nursery, "power", false);
    expect((await w.cam(DEMO_IDS.nursery)).on).toBe(false);
    expect(await w.state(DEMO_IDS.nursery)).toBe("off");
    await w.backend.setProperty?.(DEMO_IDS.livingRoom, "power", true);
    expect(await w.state(DEMO_IDS.livingRoom)).toBe("live");
    expect(await errorOf(w.backend.setProperty?.(DEMO_IDS.garage, "power", true) as Promise<void>)).toBe("camera_offline");
  });

  it("validates values and renames", async () => {
    const w = world();
    expect(await errorOf(w.backend.setProperty?.(DEMO_IDS.driveway, "night_vision", "bright") as Promise<void>)).toBe("bad_params");
    expect(await errorOf(w.backend.setProperty?.(DEMO_IDS.driveway, "flip", "yes") as Promise<void>)).toBe("bad_params");
    expect(await errorOf(w.backend.setProperty?.(DEMO_IDS.driveway, "name", "  ") as Promise<void>)).toBe("bad_params");
    expect(await errorOf(w.backend.setProperty?.("wyze:nope", "name", "X") as Promise<void>)).toBe("bad_params");
    await w.backend.setProperty?.(DEMO_IDS.driveway, "name", " Carport ");
    await w.backend.setProperty?.(DEMO_IDS.driveway, "night_vision", "off");
    expect(await w.cam(DEMO_IDS.driveway)).toMatchObject({ name: "Carport", settings: { nightVision: "off" } });
  });

  it("a restart shows connecting, then live", async () => {
    const w = world();
    await w.backend.runAction?.(DEMO_IDS.backyard, { kind: "restart" });
    expect(await w.state(DEMO_IDS.backyard)).toBe("connecting");
    w.advance(RESTART_MS + 1);
    expect(await w.state(DEMO_IDS.backyard)).toBe("live");
    expect(await errorOf(w.backend.runAction?.(DEMO_IDS.garage, { kind: "restart" }) as Promise<void>)).toBe("camera_offline");
  });

  it("a firmware update installs the latest and restarts", async () => {
    const w = world();
    const before = (await w.cam(DEMO_IDS.nursery)).firmware;
    expect(w.backend.extras(DEMO_IDS.nursery).latestFirmware).not.toBe(before);
    await w.backend.runAction?.(DEMO_IDS.nursery, { kind: "firmware_update" });
    expect((await w.cam(DEMO_IDS.nursery)).firmware).toBe(w.backend.extras(DEMO_IDS.nursery).latestFirmware);
    expect(await w.state(DEMO_IDS.nursery)).toBe("connecting");
  });

  it("the siren stops by itself", async () => {
    const w = world();
    await w.backend.runAction?.(DEMO_IDS.driveway, { kind: "siren", on: true });
    expect(w.backend.extras(DEMO_IDS.driveway).siren).toBe(true);
    w.advance(SIREN_MS + 1);
    expect(w.backend.extras(DEMO_IDS.driveway).siren).toBe(false);
    await w.backend.runAction?.(DEMO_IDS.driveway, { kind: "siren", on: true });
    await w.backend.runAction?.(DEMO_IDS.driveway, { kind: "siren", on: false });
    expect(w.backend.extras(DEMO_IDS.driveway).siren).toBe(false);
  });

  it("pan and tilt move, clamp, go home and go to presets", async () => {
    const w = world();
    const ptz = () => w.backend.extras(DEMO_IDS.nursery).ptz;
    await w.backend.runAction?.(DEMO_IDS.nursery, { kind: "ptz_move", direction: "right", steps: 3 });
    await w.backend.runAction?.(DEMO_IDS.nursery, { kind: "ptz_move", direction: "up", steps: 1 });
    expect(ptz()).toEqual({ pan: 30, tilt: 5 });
    await w.backend.runAction?.(DEMO_IDS.nursery, { kind: "ptz_move", direction: "left", steps: 100 });
    expect(ptz()?.pan).toBe(-180);
    await w.backend.runAction?.(DEMO_IDS.nursery, { kind: "ptz_preset", preset: "window" });
    expect(ptz()).toEqual({ pan: -95, tilt: 5 });
    await w.backend.runAction?.(DEMO_IDS.nursery, { kind: "ptz_home" });
    expect(ptz()).toEqual({ pan: 0, tilt: 0 });
    expect(await errorOf(w.backend.runAction?.(DEMO_IDS.nursery, { kind: "ptz_goto", pan: 400, tilt: 0 }) as Promise<void>)).toBe("bad_params");
    expect(await errorOf(w.backend.runAction?.(DEMO_IDS.nursery, { kind: "ptz_preset", preset: "Moon" }) as Promise<void>)).toBe("bad_params");
  });

  it("rejects the legacy format action even with a readable card", async () => {
    const { backend } = world();
    for (const id of [DEMO_IDS.driveway, DEMO_IDS.backyard]) {
      const before = backend.extras(id).sd;
      await expect(backend.runAction!(id, { kind: "sd_format" } as unknown as M.CameraAction))
        .rejects.toMatchObject({ code: "bad_params" });
      expect(backend.extras(id).sd).toEqual(before);
    }
  });

  it("setScenario undoes every write", async () => {
    const w = world();
    await w.backend.setProperty?.(DEMO_IDS.nursery, "power", false);
    w.backend.setScenario("default");
    expect((await w.cam(DEMO_IDS.nursery)).on).toBe(true);
    expect(w.backend.scenario()).toBe("default");
  });
});

describe("events", () => {
  it("filter by camera, type, time and limit", async () => {
    const { backend } = world();
    const all = (await backend.events?.({})) ?? [];
    const door = (await backend.events?.({ cameras: [DEMO_IDS.frontDoor] })) ?? [];
    expect(door.length).toBe(all.filter((e) => e.camera === DEMO_IDS.frontDoor).length);
    expect(door.length).toBeGreaterThan(all.length / 3);
    const people = (await backend.events?.({ types: ["person"] })) ?? [];
    expect(people.every((e) => e.type === "person")).toBe(true);
    const since = new Date(NOW - 6 * 60 * MIN).toISOString();
    expect(((await backend.events?.({ since })) ?? []).every((e) => e.at >= since)).toBe(true);
    expect((await backend.events?.({ limit: 3 }))?.map((e) => e.id)).toEqual(all.slice(0, 3).map((e) => e.id));
  });

  it("arrive every few minutes while Front door is watching", async () => {
    const w = world();
    const before = (await w.backend.events?.({ cameras: [DEMO_IDS.frontDoor] })) ?? [];
    w.advance(2 * LIVE_EVENT_MS);
    const after = (await w.backend.events?.({ cameras: [DEMO_IDS.frontDoor] })) ?? [];
    expect(after.length).toBe(before.length + 2);
    expect((await w.cam(DEMO_IDS.frontDoor)).thumbnailAt).toBe(after[0]?.at);
    await w.backend.setProperty?.(DEMO_IDS.frontDoor, "motion_detection", false);
    w.advance(2 * LIVE_EVENT_MS);
    expect((await w.backend.events?.({ cameras: [DEMO_IDS.frontDoor] }))?.length).toBe(after.length);
  });

  it("serve a scene thumbnail and a clip from the demo clips folder, and delete", async () => {
    const { backend } = world({ clipsDir: DEMO_CLIPS_DIR });
    const [first, second] = (await backend.events?.({ cameras: [DEMO_IDS.backyard] })) ?? [];
    const thumb = await backend.eventMedia?.(first?.id as string, "thumbnail");
    expect(thumb?.mimeType).toBe("image/png");
    expect([...(thumb?.data.subarray(0, 4) ?? [])]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(await errorOf(backend.eventMedia?.("nope", "thumbnail") as Promise<unknown>)).toBe("bad_params");
    const all = (await backend.events?.({})) ?? [];
    const withClip = all.find((e) => e.hasClip && e.camera === DEMO_IDS.driveway);
    const clip = await backend.eventMedia?.(withClip?.id as string, "clip");
    expect(clip?.mimeType).toBe("video/mp4");
    expect(clip?.data).toEqual(new Uint8Array(readFileSync(path.join(DEMO_CLIPS_DIR, "events", "driveway.mp4"))));
    expect(new TextDecoder().decode(clip?.data.subarray(4, 8))).toBe("ftyp");
    const noClip = all.find((e) => !e.hasClip);
    expect(noClip).toBeDefined();
    if (noClip) expect(await errorOf(backend.eventMedia?.(noClip.id, "clip") as Promise<unknown>)).toBe("bad_params");
    await backend.deleteEvents?.([first?.id as string, second?.id as string]);
    const left = (await backend.events?.({ cameras: [DEMO_IDS.backyard] })) ?? [];
    expect(left.map((e) => e.id)).not.toContain(first?.id);
    expect(await errorOf(backend.deleteEvents?.([first?.id as string]) as Promise<void>)).toBe("bad_params");
  });

  it("have an event clip for every scene, and answer not_supported for clips without the clips folder", async () => {
    for (const scene of SCENE_IDS) expect(existsSync(demoEventClip(DEMO_CLIPS_DIR, scene)), scene).toBe(true);
    const { backend } = world();
    const withClip = ((await backend.events?.({})) ?? []).find((e) => e.hasClip);
    expect(await errorOf(backend.eventMedia?.(withClip?.id as string, "clip") as Promise<unknown>)).toBe("not_supported");
    const missing = world({ clipsDir: path.join(DEMO_CLIPS_DIR, "nowhere") }).backend;
    expect(await errorOf(missing.eventMedia?.(withClip?.id as string, "clip") as Promise<unknown>)).toBe("not_supported");
  });
});

describe("demo stream server", () => {
  it("switches quality, restarts and refuses to stream off or offline cameras", async () => {
    const w = world();
    const live = async () => (await w.streams.status(DEMO_IDS.driveway))[0] as M.StreamStatus;
    expect((await live()).height).toBe(720);
    await w.streams.setQuality(DEMO_IDS.driveway, "sd");
    expect((await live()).height).toBe(360);
    await w.streams.restart(DEMO_IDS.driveway);
    expect((await live()).state).toBe("connecting");
    w.advance(RECONNECT_MS + 1);
    expect(await live()).toMatchObject({ state: "live", lastError: null });
    expect(await errorOf(w.streams.connect(DEMO_IDS.driveway, "v=0"))).toBe("stream_error");
    expect(await errorOf(w.streams.connect(DEMO_IDS.garage, "v=0"))).toBe("camera_offline");
    expect(await errorOf(w.streams.restart(DEMO_IDS.livingRoom))).toBe("camera_offline");
    expect(await errorOf(w.streams.status("wyze:nope"))).toBe("bad_params");
  });

  it("reports the demo clips' size and rate: HD 1280x720 and SD 640x360, at 15 fps", async () => {
    const w = world();
    const live = (await w.streams.status()).filter((s) => s.state === "live");
    expect(live.length).toBeGreaterThan(0);
    for (const s of live) {
      expect(s, s.camera).toMatchObject({ width: 1280, height: 720 });
      // The fps wanders one frame down now and then.
      expect([14, 15], s.camera).toContain(s.fps);
    }
    await w.streams.setQuality(DEMO_IDS.driveway, "sd");
    expect((await w.streams.status(DEMO_IDS.driveway))[0]).toMatchObject({ width: 640, height: 360 });
  });

  it("wanders fps and kbps a little with the clock", async () => {
    const w = world();
    const seen = new Set<number>();
    for (let i = 0; i < 10; i++) {
      seen.add((await w.streams.status(DEMO_IDS.nursery))[0]?.kbps as number);
      w.advance(3_000);
    }
    expect(seen.size).toBeGreaterThan(3);
    for (const k of seen) expect(Math.abs(k - 900)).toBeLessThan(900 * 0.1);
  });
});

describe("scenarios", () => {
  it("signed_out lists nothing until sign-in", async () => {
    const { backend } = world({ scenario: "signed_out" });
    expect((await backend.status()).signedIn).toBe(false);
    expect(await errorOf(backend.cameras())).toBe("not_signed_in");
    await backend.login({});
    expect(await backend.cameras()).toHaveLength(7);
    await backend.logout();
    expect((await backend.status()).account).toBeNull();
  });

  it("empty has no cameras or events", async () => {
    const { backend, streams } = world({ scenario: "empty" });
    expect(await backend.cameras()).toEqual([]);
    expect(await backend.events?.({})).toEqual([]);
    expect(await streams.status()).toEqual([]);
  });

  it("slow waits before reads and writes", async () => {
    const { backend } = world({ scenario: "slow", slowMs: 40 });
    const start = performance.now();
    await backend.cameras();
    expect(performance.now() - start).toBeGreaterThanOrEqual(35);
  });

  it("reconnecting drops exactly one stream", async () => {
    const { streams } = world({ scenario: "reconnecting" });
    const drop = (await streams.status()).filter((s) => s.state === "reconnecting");
    expect(drop.map((s) => s.camera)).toEqual([DEMO_IDS.driveway]);
    expect(drop[0]?.lastError?.code).toBe("stream_error");
  });
});

describe("scenes", () => {
  it("draws every camera's scene by day and by night", async () => {
    const backend: DemoBackend = createDemoBackend({ clock: () => NOW });
    const scenes = backend.world.fixtures().cameras.map((dc) => dc.scene);
    expect(new Set(scenes).size).toBe(7);
    for (const id of SCENE_IDS) {
      const day = sceneSvg(id);
      const night = sceneSvg(id, { night: true, time: "2026-12-04 16:42:07", label: `<${id}>` });
      expect(day).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1600 900"/);
      expect(day).not.toBe(night);
      expect(night).toContain("2026-12-04 16:42:07");
      expect(night).not.toContain(`<${id}>`);
      expect(day.match(/<svg/g)).toHaveLength(1);
      expect(sceneDataUrl(id)).toMatch(/^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
    }
  });
});
