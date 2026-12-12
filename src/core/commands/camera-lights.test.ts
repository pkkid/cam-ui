import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { BackendError } from "../errors";
import type { SettingsSnapshot } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import { currentPolicy, type LightPolicy } from "../settings-groups/camera-lights";
import { valuesOf } from "../settings-groups/camera-rules";
import { demoEngine, runErr, runOk } from "./testkit";

const camera = DEMO_IDS.driveway;
const set = "camera.light_policy.set";
const expected: LightPolicy = { mode: "auto", brightness: "high", trigger: "custom", custom: ["person", "vehicle"] };
const edit = { camera, expected, policy: { ...expected, brightness: "low" } };
const manual = { camera, expected, policy: { ...expected, mode: "manual" } };
const get = "camera.settings.get";
const read = { camera, group: "lights" };
type Snapshot = SettingsSnapshot<"lights">;

function fixture() {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  return {
    backend, engine, original: backend.setLightPolicy!, writes: vi.spyOn(backend, "setLightPolicy"), outputs: vi.spyOn(backend, "setProperty"),
    reads: vi.spyOn(backend.settings!, "lights"),
  };
}

afterEach(() => vi.useRealTimers());

describe("lighting policy", () => {
  it.each(["spotlight", "floodlight"] as const)("verifies coupled edits independently of %s output", async kind => {
    const { backend, engine, writes, outputs } = fixture();
    const camera = kind === "spotlight" ? DEMO_IDS.driveway : DEMO_IDS.backyard;
    const initial = await runOk<Snapshot>(get, { camera, group: "lights" }, engine);
    const original = currentPolicy(initial.fields)!;
    expect(original).toEqual({ ...expected, ...(kind === "floodlight" && { ambient: true }) });
    let previous = original;
    for (const patch of [
      { brightness: "low", ...(kind === "floodlight" && { ambient: false }) },
      { trigger: "all_motion", custom: [] }, { trigger: "smart", custom: [] },
      { trigger: "custom", custom: ["package", "pet"] }, { mode: "manual" },
    ]) {
      const policy = { ...previous, ...patch } as LightPolicy;
      const result = await runOk<Snapshot>(set, { camera, policy, expected: previous, confirm: true }, engine);
      expect(currentPolicy(result.fields)).toEqual(policy);
      expect(result.fields[kind]).toEqual({ availability: "supported", value: false });
      previous = policy;
    }
    expect(writes).toHaveBeenCalledTimes(5);
    expect(outputs).not.toHaveBeenCalled();
    await runOk(`camera.${kind}.set`, { camera, on: true }, engine);
    const after = await runOk<Snapshot>(get, { camera, group: "lights" }, engine);
    expect(currentPolicy(after.fields)).toEqual(previous);
    expect(after.fields[kind]).toMatchObject({ value: true });
    backend.setScenario("default");
    expect(currentPolicy((await backend.settings!.lights!(camera, { fresh: true })).fields)).toEqual(original);
  });

  it("keeps lighting separate from card recording, image settings and alerts on the same camera", async () => {
    const { engine, outputs, writes } = fixture();
    const snapshot = <G extends SettingsSnapshot["group"]>(group: G) =>
      runOk<SettingsSnapshot<G>>(get, { camera, group, fresh: true }, engine);
    const rules = (await snapshot("rules")).fields;
    const alerts = (await snapshot("alerts")).fields;
    const card = { cardRevision: 1, enabled: true, mode: "continuous" };
    const change = { camera, enabled: true, mode: "events_only", expected: card };
    expect((await runErr("camera.sd_recording.set", change, engine)).code).toBe("needs_confirm");
    await runOk("camera.sd_recording.set", { ...change, confirm: true }, engine);
    await runOk("camera.timestamp.set", { camera, enabled: false, expected: true }, engine);
    const storage = (await snapshot("storage")).fields;
    const image = (await snapshot("image")).fields;
    expect(storage.mode).toMatchObject({ value: "events_only" });
    expect(image.timestamp).toMatchObject({ value: false });

    // Broader coverage and brightness edits require no confirmation, even while the lamp is on.
    await runOk("camera.spotlight.set", { camera, on: true }, engine);
    const policy = { ...edit.policy, trigger: "all_motion", custom: [] };
    const result = await runOk<Snapshot>(set, { camera, expected, policy }, engine);
    expect(result.fields.spotlight).toMatchObject({ value: true });
    expect(outputs).toHaveBeenCalledTimes(1);
    await runOk("camera.spotlight.set", { camera, on: false }, engine);
    expect(currentPolicy((await snapshot("lights")).fields)).toEqual(policy);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(outputs).toHaveBeenCalledTimes(2);
    expect((await snapshot("storage")).fields).toEqual(storage);
    expect((await snapshot("image")).fields).toEqual(image);
    expect((await snapshot("rules")).fields).toEqual(rules);
    expect((await snapshot("alerts")).fields).toEqual(alerts);
  });

  it("keeps custom lamp choices independent of Record and Notify in both directions", async () => {
    const { engine, writes, outputs } = fixture();
    const readRules = async () => (await runOk<SettingsSnapshot<"rules">>(get, { camera, group: "rules", fresh: true }, engine)).fields;
    const readLights = async () => (await runOk<Snapshot>(get, { ...read, fresh: true }, engine)).fields;
    const initial = await readLights();
    const rules = valuesOf(await readRules())!;
    const value = { ...rules, record: ["person"], notify: ["package"] };
    await runOk("camera.rules.set", { camera, expected: rules, value, confirm: true }, engine);
    expect(await readLights()).toEqual(initial);
    const savedRules = await readRules();
    expect(valuesOf(savedRules)).toEqual(value);

    // Pet is neither recorded nor notified. The lamp can still use it.
    const policy = { ...expected, custom: ["pet"] };
    await runOk(set, { camera, expected, policy, confirm: true }, engine);
    const saved = await readLights();
    expect(saved.custom).toEqual({ ...initial.custom, value: ["pet"] });
    expect(saved.spotlight).toEqual({ availability: "supported", value: false });
    expect(await readRules()).toEqual(savedRules);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(outputs).not.toHaveBeenCalled();
  });

  it("rejects malformed drafts, unavailable choices and ungranted writes before dispatch", async () => {
    const { backend, engine, writes, outputs } = fixture();
    for (const patch of [{ trigger: "person" }, { custom: [] }, { custom: ["sound"] }, { custom: ["pet", "pet"] },
      { trigger: "smart" }, { mode: false }, { brightness: 99 }, { on: true }]) {
      expect((await runErr(set, { ...edit, policy: { ...expected, ...patch } }, engine)).code).toBe("bad_params");
    }
    expect((await runErr(set, { ...edit, expected: undefined }, engine)).code).toBe("bad_params");
    expect((await runErr(set, { ...edit, policy: { ...expected, ambient: true } }, engine)).code).toBe("not_supported");
    expect((await runErr(set, { ...edit, camera: DEMO_IDS.frontDoor }, engine)).code).toBe("not_supported");
    const simple = { ...expected, trigger: "all_motion", custom: [] };
    expect((await runErr(set, { camera: DEMO_IDS.garage, expected: simple, policy: simple }, engine)).code).toBe("camera_offline");
    const shared = createDemoBackend({ readOnlyCamera: camera });
    expect((await runErr(set, edit, demoEngine({ backend: shared }))).code).toBe("not_supported");
    for (const surface of ["cli", "mcp"] as const) {
      const denied = demoEngine({ backend, surface, authorize: async () => "Read only" });
      expect((await runErr(set, edit, denied)).code).toBe("access_denied");
    }
    const target = backend.world.camera(camera).camera;
    target.capabilities = target.capabilities.filter(c => c !== "light_smart");
    expect(await runOk(get, read, engine)).toMatchObject({ fields: { custom: { availability: "unentitled" }, trigger: { availability: "unsupported" } } });
    expect((await runErr(set, edit, engine)).code).toBe("not_supported");
    expect(writes).not.toHaveBeenCalled();
    expect(outputs).not.toHaveBeenCalled();
  });

  it("asks before reducing coverage and checks the confirmed baseline again inside the queue", async () => {
    const { engine, writes, reads } = fixture();
    expect(await runErr(set, manual, engine)).toMatchObject({ code: "needs_confirm", message: expect.stringContaining("Driveway") });
    expect((await runErr(set, { ...edit, policy: { ...expected, custom: ["vehicle"] } }, engine)).code).toBe("needs_confirm");
    expect(writes).not.toHaveBeenCalled();
    const results = await Promise.all([engine.execute(set, edit), engine.execute(set, { ...manual, confirm: true })]);
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(results.find(r => !r.ok)).toMatchObject({ ok: false, error: { code: "brand_error", message: expect.stringContaining("Reload") } });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(reads.mock.calls).toEqual(Array(3).fill([camera, { fresh: true, verify: true }]));
  });

  it("rejects mismatched or stale reads, including planted backend data", async () => {
    const { reads, engine, writes } = fixture();
    const initial = await runOk<Snapshot>(get, read, engine);
    for (const patch of [{ camera: DEMO_IDS.backyard }, { stale: true }, { token: "wyze://planted" }]) {
      reads.mockResolvedValueOnce({ ...initial, ...patch });
      const err = await runErr(set, edit, engine);
      expect(err.code).toBe("brand_error");
      expect(JSON.stringify(err)).not.toContain("planted");
    }
    expect(writes).not.toHaveBeenCalled();
  });

  it("discards a late read, then rejects a save interrupted by sign-out", async () => {
    const { engine, writes, reads, backend, original } = fixture();
    const initial = await runOk<Snapshot>(get, read, engine);
    let release!: (s: Snapshot) => void;
    reads.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const old = engine.execute(get, read);
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
    await runOk(set, edit, engine);
    release(initial);
    expect(await old).toMatchObject({ ok: false, error: { code: "brand_error" } });

    let resume!: () => void;
    writes.mockImplementationOnce(async (...args) => {
      await new Promise<void>(resolve => { resume = resolve; });
      return original(...args);
    });
    const pending = engine.execute(set, { camera, expected: edit.policy, policy: expected });
    await vi.waitFor(() => expect(writes).toHaveBeenCalledTimes(2));
    await runOk("auth.logout", { brand: "demo" }, engine);
    resume();
    expect(await pending).toMatchObject({ ok: false, error: { code: "not_signed_in" } });
    await backend.login({});
    expect(currentPolicy((await backend.settings!.lights!(camera, { fresh: true })).fields)).toEqual(edit.policy);
  });

  it("honors the read budget, keeps partial failures unverified and never repeats a send", async () => {
    const { engine, backend, reads, writes } = fixture();
    backend.canRecheckSettings = async () => false;
    writes.mockResolvedValueOnce(undefined);
    expect((await runErr(set, edit, engine)).code).toBe("brand_error");
    expect(reads).toHaveBeenCalledTimes(2);
    writes.mockRejectedValueOnce(new BackendError("brand_error", "Partial", { setting: { state: "unverified", reason: "partial" } }));
    expect((await runErr(set, edit, engine)).detail?.setting).toEqual({ state: "unverified", reason: "partial" });
    expect(writes).toHaveBeenCalledTimes(2);
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it("does not accept an acknowledgement as configuration readback or resend a timed out write", async () => {
    vi.useFakeTimers();
    const { engine, writes, reads } = fixture();
    writes.mockResolvedValueOnce(undefined);
    const pending = engine.execute(set, edit);
    await vi.advanceTimersByTimeAsync(WRITE_SETTLE_SEC * 1000);
    expect(await pending).toMatchObject({ ok: false, error: { message: expect.stringContaining("different") } });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(reads).toHaveBeenCalledTimes(3);
    writes.mockRejectedValueOnce(new BackendError("network_error", "timeout"));
    expect((await runErr(set, edit, engine)).detail?.setting).toEqual({ state: "unverified", reason: "timeout" });
    expect(writes).toHaveBeenCalledTimes(2);
  });
});
