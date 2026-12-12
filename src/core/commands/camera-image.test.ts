import { describe, expect, it, vi } from "vitest";
import { createDemoBackend, createDemoStreams, DEMO_IDS } from "../demo";
import { BackendError } from "../errors";
import type { CameraView, SettingsSnapshot } from "../model";
import { demoEngine, runErr, runOk } from "./testkit";

const camera = DEMO_IDS.driveway;
const read = (engine: ReturnType<typeof demoEngine>, id: string = camera) =>
  runOk<SettingsSnapshot<"image">>("camera.settings.get", { camera: id, group: "image", fresh: true }, engine);

describe("image and recorded audio", () => {
  for (const [cap, field, param, value, expected] of [
    ["night_vision", "nightVision", "mode", "on", "auto"],
    ["night_switch", "nightSwitch", "mode", "dusk", "dark"],
    ["infrared", "infrared", "mode", "near", "far"],
    ["status_light", "statusLight", "enabled", false, true],
    ["flip", "flipped", "flipped", true, false],
    ["timestamp", "timestamp", "enabled", false, true],
    ["logo", "logo", "enabled", false, true],
    ["record_sound", "recordSound", "enabled", false, true],
  ] as const) {
    const id = `camera.${cap}.set`;
    it(`${id} validates, authorizes, verifies and refuses stale edits`, async () => {
      const backend = createDemoBackend();
      const engine = demoEngine({ backend });
      const params = { camera, [param]: value, expected, ...(cap === "record_sound" ? { confirm: true } : {}) };
      expect((await runErr(id, { ...params, [param]: "invalid" }, engine)).code).toBe("bad_params");
      expect((await runErr(id, { ...params, camera: DEMO_IDS.shed }, engine)).code).toBe("not_supported");
      for (const surface of ["cli", "mcp"] as const) {
        const denied = demoEngine({ backend, surface, authorize: async () => "Read only" });
        expect((await runErr(id, params, denied)).code).toBe("access_denied");
      }
      const reader = vi.spyOn(backend.settings!, "image");
      expect(await runOk(id, params, engine)).toMatchObject({ camera, setting: field, value });
      expect(reader.mock.calls).toEqual(Array(2).fill([camera, { fresh: true, verify: true }]));
      expect((await read(engine)).fields[field]).toMatchObject({ value });
      expect((await runErr(id, params, engine)).message).toContain("changed");
      if (cap === "flip" || cap === "night_vision") {
        expect((await runOk<CameraView>("camera.get", { camera }, engine)).settings).toMatchObject({ [field]: value });
      }
    });
  }
});

it("honors reported modes, even when a queued edit changes the prerequisite", async () => {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  const write = vi.spyOn(backend, "setImage");
  const night = "camera.night_vision.set";
  const ir = "camera.infrared.set";
  const threshold = "camera.night_switch.set";
  const pan = DEMO_IDS.nursery;
  expect((await read(engine, pan)).fields.infrared).toMatchObject({ choices: ["far", "off"] });
  expect((await runErr(ir, { camera: pan, mode: "near" }, engine)).code).toBe("bad_params");
  const [off, blocked] = await Promise.all([
    engine.execute(night, { camera, mode: "off" }), engine.execute(ir, { camera, mode: "near" }),
  ]);
  expect(off.ok).toBe(true);
  expect(blocked).toMatchObject({ ok: false, error: { code: "bad_params" } });
  await runOk(night, { camera, mode: "on" }, engine);
  expect((await runErr(threshold, { camera, mode: "dusk" }, engine)).code).toBe("bad_params");
  expect(write).not.toHaveBeenCalled();
  await runOk(ir, { camera, mode: "near" }, engine);
  expect((await read(engine)).fields).toMatchObject({ nightSwitch: { value: "dark" }, infrared: { value: "near" } });
});

it("keeps Record sound distinct from listening, Talk, playback and detection", async () => {
  const backend = createDemoBackend();
  const streams = createDemoStreams(backend);
  const connect = vi.spyOn(streams, "connect");
  const talk = vi.spyOn(streams, "talk");
  const restart = vi.spyOn(streams, "restart");
  const write = vi.spyOn(backend, "setImage");
  const engine = demoEngine({ backend, streams });
  const id = "camera.record_sound.set";
  const setting = { camera, enabled: false };
  const before = await runOk("camera.get", { camera }, engine);
  const card = async () => (await runOk<SettingsSnapshot<"storage">>("camera.sd.get", { camera }, engine)).fields;
  const storage = await card();
  expect(storage).not.toHaveProperty("recordSound");
  expect(await runErr(id, setting, engine)).toMatchObject({ code: "needs_confirm", message: expect.stringMatching(/Driveway.*no sound/) });
  expect(write).not.toHaveBeenCalled();
  await runOk(id, { ...setting, confirm: true }, engine);
  expect(write).toHaveBeenCalledTimes(1);
  expect((await read(engine)).fields.recordSound).toMatchObject({ value: false });
  expect(await card()).toEqual(storage);
  expect(await runOk("camera.get", { camera }, engine)).toEqual(before);
  await runOk(id, { camera, enabled: true }, engine);
  expect(connect).not.toHaveBeenCalled();
  expect(talk).not.toHaveBeenCalled();
  expect(restart).not.toHaveBeenCalled();
});

it("distinguishes missing, offline, session-only, permission and failed reads", async () => {
  const backend = createDemoBackend({ scenario: "reconnecting" });
  const streams = createDemoStreams(backend);
  const engine = demoEngine({ backend, streams });
  const send = vi.spyOn(streams, "setting");
  expect((await read(engine)).fields).toMatchObject({
    logo: { availability: "unavailable", reason: "session_required" }, timestamp: { value: true },
  });
  expect((await runErr("camera.logo.set", { camera, enabled: false }, engine)).code).toBe("camera_offline");
  expect(send).not.toHaveBeenCalled();
  await runOk("camera.timestamp.set", { camera, enabled: false }, engine);
  expect((await read(engine, DEMO_IDS.frontDoor)).fields.timestamp).toEqual({ availability: "unsupported" });
  expect((await read(engine, DEMO_IDS.garage)).fields.timestamp).toEqual({ availability: "unavailable", reason: "offline" });
  backend.world.camera(camera).camera.settings.nightVision = null;
  expect((await read(engine)).fields.nightVision).toEqual({ availability: "unavailable", reason: "read_failed" });
  const shared = demoEngine({ backend: createDemoBackend({ readOnlyCamera: camera }) });
  expect((await read(shared)).fields.recordSound).toMatchObject({ availability: "read_only", value: true });
  expect((await runErr("camera.record_sound.set", { camera, enabled: true }, shared)).code).toBe("not_supported");
});

it("does not send or dial if the actual stream disappears before dispatch", async () => {
  const backend = createDemoBackend();
  const streams = createDemoStreams(backend);
  const setting = vi.spyOn(streams, "setting");
  const connect = vi.spyOn(streams, "connect");
  vi.spyOn(streams, "status").mockResolvedValue([]);
  const engine = demoEngine({ backend, streams });
  expect((await runErr("camera.logo.set", { camera, enabled: false }, engine)).code).toBe("camera_offline");
  expect(setting).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
});

it("rejects an unchanged acknowledgement and a failed verification without replaying", async () => {
  const backend = createDemoBackend();
  backend.canRecheckSettings = async () => false;
  const engine = demoEngine({ backend });
  const write = vi.spyOn(backend, "setImage").mockResolvedValueOnce(undefined);
  const id = "camera.timestamp.set";
  const params = { camera, enabled: false };
  expect((await runErr(id, params, engine)).detail?.setting).toEqual({ state: "mismatch", actual: true });
  const before = await read(engine);
  vi.spyOn(backend.settings!, "image").mockResolvedValueOnce(before).mockRejectedValueOnce(new BackendError("network_error", "planted secret"));
  const error = await runErr(id, params, engine);
  expect(error.detail?.setting).toEqual({ state: "unverified", reason: "timeout" });
  expect(JSON.stringify(error)).not.toContain("planted");
  expect(write).toHaveBeenCalledTimes(2);
  expect((await read(engine)).fields.timestamp).toMatchObject({ value: false });
});

it("invalidates a pending read based on the old picture orientation", async () => {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  const detection = await backend.settings!.detection!(camera, { fresh: true });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const delayed = vi.spyOn(backend.settings!, "detection").mockImplementationOnce(async () => { await gate; return detection; });
  const pending = engine.execute("camera.settings.get", { camera, group: "detection" });
  await vi.waitFor(() => expect(delayed).toHaveBeenCalled());
  await runOk("camera.flip.set", { camera, flipped: true, expected: false }, engine);
  release();
  expect(await pending).toMatchObject({ ok: false, error: { message: expect.stringMatching(/changed/) } });
  expect((await read(engine)).fields.flipped).toMatchObject({ value: true });
});
