import { describe, expect, it, vi } from "vitest";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { BackendError } from "../errors";
import type { SettingsSnapshot } from "../model";
import { currentPolicy } from "../settings-groups/camera-lights";
import { WRITE_SETTLE_SEC } from "../poll";
import { demoEngine, runErr, runOk } from "./testkit";

const camera = DEMO_IDS.driveway;
const get = "camera.settings.get";
const fields = { camera, group: "detection" };
const motion = "camera.motion_sensitivity.set";
const enable = "camera.motion_warning.enable";
const disable = "camera.motion_warning.disable";
const sound = "camera.warning_sound.set";

describe("detection controls", () => {
  it.each([
    [motion, { expected: 64, value: 70 }, "motionSensitivity", 70],
    ["camera.sound_sensitivity.set", { expected: 35, value: 40 }, "soundSensitivity", 40],
    ["camera.motion_tagging.set", { expected: true, enabled: false }, "motionTagging", false],
    [enable, { expected: false, confirm: true }, "motionWarning", true],
    [disable, { expected: true }, "motionWarning", false],
    [sound, { expected: "voice", sound: "tone" }, "warningSound", "tone"],
  ] as const)("gates %s and verifies one dispatch with fresh reads", async (id, change, key, value) => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend });
    if (id === disable) await runOk(enable, { camera, expected: false, confirm: true }, engine);
    const read = vi.spyOn(backend.settings!, "detection");
    const write = vi.spyOn(backend, "setDetection");
    const params = { camera, ...change };
    expect((await runErr(id, { ...params, expected: null }, engine)).code).toBe("bad_params");
    expect((await runErr(id, { ...params, camera: DEMO_IDS.shed }, engine)).code).toBe("not_supported");
    expect((await runErr(id, params, demoEngine({ backend, surface: "cli", authorize: async () => "Read only" }))).code).toBe("access_denied");
    expect(write).not.toHaveBeenCalled();
    expect(await runOk(id, params, engine)).toMatchObject({ camera, setting: key, value });
    expect(read.mock.calls).toEqual(Array(2).fill([camera, { fresh: true, verify: true }]));
    expect(await runOk(get, fields, engine)).toMatchObject({ fields: { [key]: { value }, motionDetection: { value: true } } });
    expect((await runErr(id, params, engine)).message).toMatch(/changed/i);
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe("detection safeguards", () => {
  it("uses each field's own bounds, step origin and choices, even at dispatch", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend });
    const pan = DEMO_IDS.nursery;
    const write = vi.spyOn(backend, "setDetection");
    for (const value of [0, 4, 5.5, 11]) {
      expect((await runErr(motion, { camera: pan, expected: 5, value, confirm: true }, engine)).code).toBe("bad_params");
    }
    for (const value of [0, 38, 100]) {
      expect((await runErr("camera.sound_sensitivity.set", { camera, expected: 35, value, confirm: true }, engine)).code).toBe("bad_params");
    }
    expect((await runErr(sound, { camera: DEMO_IDS.frontDoor, expected: "voice", sound: "tone" }, engine)).code).toBe("bad_params");
    expect(write).not.toHaveBeenCalled();
    await expect(backend.setDetection!(pan, "motionSensitivity", 6, 5)).rejects.toMatchObject({ code: "bad_params" });
    await runOk(motion, { camera: pan, expected: 5, value: 9 }, engine);
    await runOk(motion, { camera: pan, expected: 9, value: 1, confirm: true }, engine);
    expect((await runErr(enable, { camera: pan, expected: false }, engine)).code).toBe("not_supported");
    backend.setScenario("default");
    expect(await runOk(get, { ...fields, camera: pan }, engine)).toMatchObject({ fields: { motionSensitivity: { value: 5 } } });
  });

  it("never plays or arms on selection and never bypasses confirmation by forging the baseline", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend });
    const action = vi.spyOn(backend, "runAction");
    const write = vi.spyOn(backend, "setDetection");
    expect((await runErr(enable, { camera, expected: false, confirm: false }, engine))).toMatchObject({ code: "needs_confirm", message: expect.stringContaining("audible") });
    expect((await runErr(motion, { camera, expected: 64, value: 50 }, engine)).code).toBe("needs_confirm");
    expect((await runErr("camera.sound_sensitivity.set", { camera, expected: 35, value: 25 }, engine)).code).toBe("needs_confirm");
    expect((await runErr(motion, { camera, expected: 1, value: 50 }, engine)).code).toBe("brand_error");
    expect(write).not.toHaveBeenCalled();
    await runOk(sound, { camera, expected: "voice", sound: "tone" }, engine);
    expect(write).toHaveBeenCalledExactlyOnceWith(camera, "warningSound", "tone", "voice");
    expect(await runOk(get, fields, engine)).toMatchObject({ fields: { motionWarning: { value: false }, warningSound: { value: "tone" } } });
    expect(action).not.toHaveBeenCalled();
  });

  it("rejects stale, wrong-camera, read-only and hidden fields before dispatch", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend });
    const write = vi.spyOn(backend, "setDetection");
    const baseline = await backend.settings!.detection!(camera, { fresh: true });
    const read = vi.spyOn(backend.settings!, "detection");
    for (const extra of [{ stale: true }, { camera: "other" }, { token: "planted" }]) {
      read.mockResolvedValueOnce({ ...baseline, ...extra });
      const err = await runErr(motion, { camera, expected: 64, value: 70 }, engine);
      expect(err.code).toBe("brand_error");
      expect(JSON.stringify(err)).not.toContain("planted");
    }
    for (const field of [{ availability: "read_only", value: 64, reason: "permission" }, { availability: "unentitled" }] as const) {
      read.mockResolvedValueOnce({ ...baseline, fields: { ...baseline.fields, motionSensitivity: field } });
      expect((await runErr(motion, { camera, expected: 64, value: 70 }, engine)).code).toBe("not_supported");
    }
    expect(write).not.toHaveBeenCalled();
    const shared = demoEngine({ backend: createDemoBackend({ readOnlyCamera: camera }) });
    expect(await runOk(get, fields, shared)).toMatchObject({ fields: { motionSensitivity: { availability: "read_only" } } });
    expect((await runErr(motion, { camera, expected: 64, value: 70 }, shared)).code).toBe("not_supported");
  });

  it("rechecks a new baseline and lost capability at dispatch", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend });
    const dc = backend.world.camera(camera);
    const dispatch = backend.setDetection!;
    const write = vi.spyOn(backend, "setDetection");
    const params = { camera, expected: 64, value: 70 };
    write.mockImplementationOnce((...args) => {
      const current = dc.detection!.motionSensitivity;
      if (current.availability === "supported") current.value = 75;
      return dispatch(...args);
    });
    expect((await runErr(motion, params, engine)).message).toContain("75");
    write.mockImplementationOnce((...args) => {
      dc.camera.capabilities = dc.camera.capabilities.filter(c => c !== "motion_sensitivity");
      return dispatch(...args);
    });
    expect((await runErr(motion, { ...params, expected: 75, value: 80 }, engine)).code).toBe("not_supported");
    expect(dc.detection!.motionSensitivity).toMatchObject({ value: 75 });
  });

  it("serializes two drafts and rejects the old baseline", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend });
    const write = vi.spyOn(backend, "setDetection");
    const results = await Promise.all([70, 75].map(value => engine.execute(motion, { camera, expected: 64, value })));
    expect(results).toMatchObject([{ ok: true }, { ok: false, error: { message: expect.stringContaining("70") } }]);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("rechecks a mismatch once, reports the actual value, and never resends on timeout", async () => {
    vi.useFakeTimers();
    try {
      const backend = createDemoBackend();
      const engine = demoEngine({ backend });
      const write = vi.spyOn(backend, "setDetection").mockResolvedValueOnce(undefined);
      const read = vi.spyOn(backend.settings!, "detection");
      const params = { camera, expected: 64, value: 85 };
      const pending = runErr(motion, params, engine);
      await vi.advanceTimersByTimeAsync(WRITE_SETTLE_SEC * 1000);
      expect(await pending).toMatchObject({ code: "brand_error", message: expect.stringContaining("64") });
      expect(read).toHaveBeenCalledTimes(3);
      expect(write).toHaveBeenCalledTimes(1);
      write.mockRejectedValueOnce(new BackendError("network_error", "timeout"));
      expect(await runErr(motion, params, engine)).toMatchObject({ detail: { setting: { state: "unverified", reason: "timeout" } } });
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

it.each([
  [DEMO_IDS.driveway, "spotlight"],
  [DEMO_IDS.backyard, "floodlight"],
] as const)("keeps warnings and lighting independent on %s without firing the %s or changing recordings", async (camera, lamp) => {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  const read = <G extends SettingsSnapshot["group"]>(group: G) =>
    runOk<SettingsSnapshot<G>>(get, { camera, group, fresh: true }, engine);
  const unrelated = ["setProperty", "runAction", "setImage", "setSdRecording", "setRules"] as const;
  const writes = unrelated.map(method => vi.spyOn(backend, method));
  const policy = vi.spyOn(backend, "setLightPolicy");
  const detection = vi.spyOn(backend, "setDetection");
  const lights = (await read("lights")).fields;
  const expected = currentPolicy(lights)!;
  const recording = async () => ({ image: (await read("image")).fields, storage: (await read("storage")).fields, rules: (await read("rules")).fields });
  const before = await recording();

  await runOk(enable, { camera, expected: false, confirm: true }, engine);
  await runOk(sound, { camera, expected: "voice", sound: "tone" }, engine);
  const warned = (await read("detection")).fields;
  expect(warned).toMatchObject({ motionWarning: { value: true }, warningSound: { value: "tone" } });
  expect((await read("lights")).fields).toEqual(lights);
  expect(policy).not.toHaveBeenCalled();

  await runOk("camera.light_policy.set", { camera, expected, policy: { ...expected, brightness: "low" } }, engine);
  expect(policy).toHaveBeenCalledTimes(1);
  expect((await read("detection")).fields).toEqual(warned);
  expect(detection).toHaveBeenCalledTimes(2);
  expect((await read("lights")).fields).toMatchObject({ brightness: { value: "low" }, [lamp]: { value: false } });
  expect(await recording()).toEqual(before);
  for (const write of writes) expect(write).not.toHaveBeenCalled();
});
