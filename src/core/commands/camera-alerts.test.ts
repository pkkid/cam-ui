import { afterEach, describe, expect, it, vi } from "vitest";
import { accessControl } from "../access";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { memorySettings } from "../engine";
import { BackendError } from "../errors";
import type { SettingsSnapshot } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import { demoEngine, runErr, runOk } from "./testkit";

const camera = DEMO_IDS.driveway;
const off = { camera, expected: true, enabled: false, confirm: true };
const read = { camera, group: "alerts", fresh: true };

afterEach(() => vi.useRealTimers());

it("keeps recognition independent of sensitivity, warnings, recorded sound and the siren", async () => {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  const action = vi.spyOn(backend, "runAction");
  const fields = async (group: "alerts" | "detection" | "image") =>
    (await runOk<SettingsSnapshot>("camera.settings.get", { ...read, group }, engine)).fields;

  const initial = await fields("alerts");
  await runOk("camera.sound_sensitivity.set", { camera, expected: 35, value: 40 }, engine);
  await runOk("camera.warning_sound.set", { camera, expected: "voice", sound: "tone" }, engine);
  await runOk("camera.record_sound.set", off, engine);
  expect(await fields("alerts")).toEqual(initial);

  await runOk("camera.smoke_alarm.set", off, engine);
  await runOk("camera.co_alarm.set", off, engine);
  expect(await fields("detection")).toMatchObject({
    motionWarning: { value: false }, warningSound: { value: "tone" }, soundSensitivity: { value: 40 },
  });
  expect(await fields("image")).toMatchObject({ recordSound: { value: false } });
  expect(backend.extras(camera).siren).toBe(false);
  expect(action).not.toHaveBeenCalled();
});

describe.each([
  ["camera.smoke_alarm.set", "smoke_alarm", "smokeAlarm", "coAlarm"],
  ["camera.co_alarm.set", "co_alarm", "coAlarm", "smokeAlarm"],
] as const)("%s", (id, capability, field, other) => {
  it("confirms reductions and verifies only the selected alarm in order, independently of push and the siren", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend });
    const write = vi.spyOn(backend, "setProperty");
    const reader = vi.spyOn(backend.settings!, "alerts");
    const action = vi.spyOn(backend, "runAction");
    const rules = async () => (await runOk<SettingsSnapshot<"rules">>("camera.settings.get", { ...read, group: "rules" }, engine)).fields;
    const before = await rules();
    expect((await runErr(id, { ...off, enabled: "false" }, engine)).code).toBe("bad_params");
    expect((await runErr(id, { ...off, expected: undefined }, engine)).code).toBe("bad_params");
    expect((await runErr(id, { ...off, camera: DEMO_IDS.frontDoor }, engine)).code).toBe("not_supported");
    expect(await runErr(id, { ...off, confirm: false }, engine)).toMatchObject({ code: "needs_confirm", message: expect.stringContaining("Driveway") });
    expect(reader).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(await runOk(id, off, engine)).toMatchObject({ setting: field, value: false });
    expect(write).toHaveBeenCalledExactlyOnceWith(camera, capability, false);
    expect(reader.mock.calls).toEqual(Array(2).fill([camera, { fresh: true, verify: true }]));
    expect(reader.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0]!);
    expect(reader.mock.invocationCallOrder[1]).toBeGreaterThan(write.mock.invocationCallOrder[0]!);
    expect(await runOk("camera.settings.get", read, engine)).toMatchObject({
      fields: { notifications: { value: true }, [field]: { value: false }, [other]: { value: true } },
    });
    expect((await runErr(id, off, engine)).detail?.setting).toEqual({ state: "conflict", actual: false });
    expect(write).toHaveBeenCalledTimes(1);
    await runOk("camera.notifications.set", off, engine);
    await runOk(id, { camera, expected: false, enabled: true }, engine);
    expect(await runOk("camera.settings.get", read, engine)).toMatchObject({
      fields: { notifications: { value: false }, [field]: { value: true }, [other]: { value: true } },
    });
    expect(await rules()).toEqual(before);
    expect(action).not.toHaveBeenCalled();
  });

  it("refuses read-only accounts and missing, unentitled or unavailable fields", async () => {
    const shared = createDemoBackend({ readOnlyCamera: camera });
    const engine = demoEngine({ backend: shared });
    expect(await runOk("camera.settings.get", read, engine)).toMatchObject({ fields: { [field]: { availability: "read_only" } } });
    expect((await runErr(id, off, engine)).code).toBe("not_supported");
    const backend = createDemoBackend();
    const editable = demoEngine({ backend });
    const write = vi.spyOn(backend, "setProperty");
    const snapshot = await backend.settings!.alerts!(camera, { fresh: true });
    const reader = vi.spyOn(backend.settings!, "alerts");
    for (const availability of ["unentitled", "unavailable", "unknown", "read_only"] as const) {
      const state = availability === "unavailable" ? { availability, reason: "offline" }
        : availability === "read_only" ? { availability, reason: "permission", value: true } : { availability };
      reader.mockResolvedValueOnce({ ...snapshot, fields: { ...snapshot.fields, [field]: state } });
      expect((await runErr(id, off, editable)).code).toBe(availability === "unavailable" ? "brand_error" : "not_supported");
    }
    reader.mockResolvedValueOnce({ ...snapshot, fields: { notifications: snapshot.fields.notifications } });
    expect((await runErr(id, off, editable)).code).toBe("not_supported");
    expect(write).not.toHaveBeenCalled();
  });

  it("never repeats an acknowledged write on mismatch or lost readback", async () => {
    vi.useFakeTimers();
    const backend = createDemoBackend();
    const engine = demoEngine({ backend });
    const write = vi.spyOn(backend, "setProperty").mockResolvedValueOnce(undefined);
    const reader = vi.spyOn(backend.settings!, "alerts");
    const pending = runErr(id, off, engine);
    await vi.advanceTimersByTimeAsync(WRITE_SETTLE_SEC * 1000);
    expect((await pending).detail?.setting).toEqual({ state: "mismatch", actual: true });
    expect(reader).toHaveBeenCalledTimes(3);
    expect(write).toHaveBeenCalledTimes(1);
    const snapshot = await backend.settings!.alerts!(camera, { fresh: true });
    reader.mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new BackendError("network_error", "planted-secret"));
    const error = await runErr(id, off, engine);
    expect(error.detail?.setting).toEqual({ state: "unverified", reason: "timeout" });
    expect(JSON.stringify(error)).not.toContain("planted-secret");
    expect(write).toHaveBeenCalledTimes(2);
  });

  it.each(["cli", "mcp"] as const)("blocks read-only %s before dispatch", async surface => {
    const settings = memorySettings({ cliAccess: "read", mcpAccess: "read" });
    const engine = demoEngine({ surface, settings, authorize: accessControl(settings, surface).authorize });
    expect((await runErr(id, off, engine)).code).toBe("access_denied");
  });
});
