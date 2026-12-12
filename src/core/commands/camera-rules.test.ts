import { expect, it, vi } from "vitest";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { BackendError } from "../errors";
import { valuesOf, type RuleValues } from "../settings-groups/camera-rules";
import { SETTING_EVENT_TYPES, type SettingsSnapshot } from "../model";
import { demoEngine, runErr, runOk } from "./testkit";

const camera = DEMO_IDS.driveway;
const get = "camera.settings.get";
const set = "camera.rules.set";
const params = { camera, group: "rules" };

it("offers eligible event types only, never a fallback for video-only cameras", async () => {
  const result = await runOk<SettingsSnapshot<"rules">>(get, params);
  expect(result.fields.notify).toMatchObject({ choices: SETTING_EVENT_TYPES });
  expect((await runErr(get, { ...params, camera: DEMO_IDS.shed })).code).toBe("not_supported");
});

async function fixture(id: string = camera) {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  const snapshot = await runOk<SettingsSnapshot<"rules">>(get, { ...params, camera: id }, engine);
  const expected = valuesOf(snapshot.fields)!;
  const write = vi.spyOn(backend, "setRules");
  const read = vi.spyOn(backend.settings!, "rules");
  const edit = (changes: Partial<RuleValues>) => ({ camera: id, expected, value: { ...expected, ...changes } });
  return { backend, engine, snapshot, expected, read, write, edit };
}

it("keeps account and model restrictions in search metadata, reads and direct writes", async () => {
  for (const [id, type] of [[DEMO_IDS.backyard, "friendly_face"], [DEMO_IDS.nursery, "vehicle"]] as const) {
    const { backend, engine, expected, snapshot, write, edit } = await fixture(id);
    expect(backend.world.camera(id).camera.ruleTypes).not.toContain(type);
    expect(JSON.stringify(snapshot)).not.toContain(type);
    expect((await runErr(set, edit({ notify: [...expected.notify, type] }), engine)).code).toBe("not_supported");
    expect(write).not.toHaveBeenCalled();
  }
});

it("validates params and grants, fails closed after a permission change and never sends to unsupported cameras", async () => {
  const { backend, engine, write, edit } = await fixture();
  const args = edit({ sound: true });
  for (const bad of [
    { camera, value: args.value }, { ...args, value: { ...args.value, enabled: true } },
    edit({ record: ["person", "person"] }), { ...args, value: { ...args.value, notify: ["wyze://planted"] } },
  ]) {
    const error = await runErr(set, bad, engine);
    expect(error.code).toBe("bad_params");
    expect(JSON.stringify(error)).not.toContain("planted");
  }
  const denied = demoEngine({ backend, surface: "cli", authorize: async () => "Read only" });
  expect((await runErr(set, args, denied)).code).toBe("access_denied");
  for (const id of [DEMO_IDS.shed, DEMO_IDS.garage]) {
    expect((await runErr(set, { ...args, camera: id }, engine)).code).toBe(id === DEMO_IDS.shed ? "not_supported" : "camera_offline");
  }
  const target = backend.world.camera(camera).camera;
  target.capabilities = target.capabilities.filter(c => c !== "event_rules");
  expect((await runErr(set, args, engine)).code).toBe("not_supported");
  expect(write).not.toHaveBeenCalled();
  const shared = demoEngine({ backend: createDemoBackend({ readOnlyCamera: camera }) });
  expect(await runOk(get, params, shared)).toMatchObject({ fields: { notify: { availability: "read_only" } } });
  expect((await runErr(set, { ...args, confirm: true }, shared)).code).toBe("not_supported");
});

it("confirms every reduction and keeps both masters, hidden bits and dormant choices intact", async () => {
  const { backend, engine, expected, write, edit } = await fixture();
  for (const change of [{ motion: false }, { notify: [] }, { record: [] }]) {
    expect(await runErr(set, edit(change), engine)).toMatchObject({ code: "needs_confirm", message: expect.stringContaining("Driveway") });
  }
  expect(write).not.toHaveBeenCalled();
  for (const command of ["camera.motion_detection.set", "camera.notifications.set"]) {
    await runOk(command, { camera, enabled: false, confirm: true }, engine);
  }
  const all = edit({ mode: "all", sound: true, notify: [...SETTING_EVENT_TYPES] });
  await runOk(set, all, engine);
  const back = { camera, expected: all.value, value: expected };
  expect((await runErr(set, back, engine)).code).toBe("needs_confirm");
  await runOk(set, { ...back, confirm: true }, engine);
  const current = backend.world.camera(camera).camera;
  expect(current.settings).toMatchObject({ motionDetection: false, notifications: false });
  // Simulate a future type temporarily unavailable to this client.
  const previous = current.ruleTypes!;
  current.ruleTypes = previous.filter(t => t !== "pet");
  const visible = valuesOf((await runOk<SettingsSnapshot<"rules">>(get, params, engine)).fields)!;
  await runOk(set, { camera, expected: visible, value: { ...visible, record: [], notify: ["sound"] }, confirm: true }, engine);
  current.ruleTypes = previous;
  const result = await runOk<SettingsSnapshot<"rules">>(get, params, engine);
  expect(valuesOf(result.fields)).toEqual({ ...expected, record: ["pet"], notify: ["sound"] });
  expect(JSON.stringify(result)).not.toContain("future");
  expect(current.settings).toMatchObject({ motionDetection: false, notifications: false });
  backend.setScenario("default");
  expect(valuesOf((await runOk<SettingsSnapshot<"rules">>(get, params, engine)).fields)).toEqual(expected);
});

it("serializes concurrent drafts and rejects a forged baseline before dispatch", async () => {
  const { engine, write, read, edit } = await fixture();
  const first = edit({ sound: true });
  const second = edit({ mode: "all" });
  const results = await Promise.all([engine.execute(set, first), engine.execute(set, second)]);
  expect(results[0]).toMatchObject({ ok: true, result: { fields: { sound: { value: true } } } });
  expect(results[1]).toMatchObject({ ok: false, error: { message: expect.stringContaining("Reload") } });
  // A caller claiming sound was already off cannot turn it off without confirmation.
  expect((await runErr(set, second, engine)).code).toBe("brand_error");
  expect(write).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(4);
  for (const call of read.mock.calls) expect(call).toEqual([camera, { fresh: true, verify: true }]);
});

it("refuses stale, wrong-camera and malformed reads without leaking backend data", async () => {
  const { engine, read, snapshot, write, edit } = await fixture();
  for (const extra of [{ stale: true }, { camera: "wrong" }, { token: "wyze://planted" }]) {
    read.mockResolvedValueOnce({ ...snapshot, ...extra });
    const error = await runErr(set, edit({ sound: true }), engine);
    expect(error.code).toBe("brand_error");
    expect(JSON.stringify(error)).not.toContain("planted");
  }
  expect(write).not.toHaveBeenCalled();
});

it("reports the actual partial result once, skips delayed reads without budget and never rolls back", async () => {
  const { backend, engine, write, read, edit } = await fixture();
  backend.canRecheckSettings = async () => false;
  write.mockRestore();
  const real = backend.setRules!;
  const partial = vi.spyOn(backend, "setRules").mockImplementationOnce((id, base, value, current) => real(id, base, { ...value, mode: base.mode }, current));
  const error = await runErr(set, edit({ sound: true, mode: "all" }), engine);
  expect(error).toMatchObject({ message: expect.stringContaining("mode is smart"), detail: { setting: { reason: "partial" } } });
  expect(read).toHaveBeenCalledTimes(2);
  expect(partial).toHaveBeenCalledTimes(1);
  expect(await runOk(get, params, engine)).toMatchObject({ fields: { sound: { value: true }, mode: { value: "smart" } } });
});

it("settles an old echo with one delayed read and never repeats a timed out write", async () => {
  vi.useFakeTimers();
  try {
    const { engine, read, write, snapshot, edit } = await fixture();
    read.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(snapshot);
    const result = engine.execute(set, edit({ sound: true }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toMatchObject({ ok: true });
    expect(read).toHaveBeenCalledTimes(3);
    write.mockRejectedValueOnce(new BackendError("network_error", "wyze://planted"));
    const error = await runErr(set, { camera, expected: edit({ sound: true }).value, value: edit({ sound: true, mode: "all" }).value }, engine);
    expect(error.detail?.setting).toEqual({ state: "unverified", reason: "timeout" });
    expect(JSON.stringify(error)).not.toContain("planted");
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("drops a write held across sign-out and sign-in before applying anything", async () => {
  const { backend, engine, edit, write, expected } = await fixture();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(backend.world, "gate").mockResolvedValueOnce().mockReturnValueOnce(held);
  const pending = engine.execute(set, edit({ sound: true }));
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  await runOk("auth.logout", { brand: "demo" }, engine);
  await runOk("auth.login.start", { brand: "demo", fields: {
    email: "another@example.com", password: "example", keyId: "example", apiKey: "example",
  } }, engine);
  release();
  expect(await pending).toMatchObject({ ok: false, error: { code: "not_signed_in" } });
  expect(valuesOf((await runOk<SettingsSnapshot<"rules">>(get, params, engine)).fields)).toEqual(expected);
});
