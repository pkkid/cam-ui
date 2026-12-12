import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import type { Backend } from "../backend";
import { demoEngine, runErr, runOk } from "../commands/testkit";
import { DEMO_IDS } from "../demo";
import { EVENT_TYPES, SETTING_EVENT_TYPES, type CameraView, type NightVision, type SettingEdit, type SettingsSnapshot } from "../model";
import { createRegistry } from "../registry";
import { alerts } from "./camera-alerts";
import { image } from "./camera-image";
import { integerSetting, isVisible, validateSettingWrite } from "./field";
import { settingsGroup, settingsSnapshot } from ".";

const camera = DEMO_IDS.driveway;
const readAt = "2026-12-11T18:00:00Z";
const supported = { availability: "supported", value: false } as const;
const snapshot = {
  camera, group: "alerts", readAt, stale: false, fields: { notifications: supported },
} satisfies SettingsSnapshot<"alerts">;
const notifications = alerts.shape.fields.shape.notifications;

describe("settings contracts", () => {
  it("registers a typed reader per group without granting any writes", async () => {
    const readers: Backend["settings"] = { alerts: async () => snapshot };
    expect(await readers.alerts?.(camera, { fresh: true })).toEqual(snapshot);
    expect(readers.image).toBeUndefined();
    expect(settingsSnapshot.parse(snapshot)).toEqual(snapshot);
    expect(z.toJSONSchema(settingsGroup).enum).toEqual(expect.arrayContaining(["alerts", "detection", "image", "lights"]));
    expect(settingsGroup.safeParse("arbitrary").success).toBe(false);
    expect(settingsSnapshot.safeParse({ ...snapshot, group: "image" }).success).toBe(false);
    expect(settingsSnapshot.safeParse({ ...snapshot, readAt: "yesterday" }).success).toBe(false);
  });

  it("keeps a pending draft distinct from confirmed data", () => {
    type Pending = Extract<SettingEdit<boolean>, { state: "saving" | "unverified" }>;
    expectTypeOf<Pending>().toExtend<{ confirmed: boolean; draft: boolean }>();
    expectTypeOf<Extract<SettingEdit<boolean>, { state: "confirmed" }>>().not.toHaveProperty("draft");
    type Mode = SettingsSnapshot<"image">["fields"]["nightVision"];
    expectTypeOf<Extract<Mode, { availability: "supported" }>["value"]>().toEqualTypeOf<NightVision>();
  });

  it.each([
    [{ availability: "read_only", value: true, reason: "permission" }, true, "not_supported"],
    [{ availability: "unknown" }, false, "not_supported"],
    [{ availability: "unsupported" }, false, "not_supported"],
    [{ availability: "unentitled" }, false, "not_supported"],
    [{ availability: "unavailable", reason: "read_failed" }, true, "brand_error"],
  ] as const)("keeps %j distinct and refuses a direct write", (field, visible, code) => {
    const parsed = notifications.parse(field);
    expect(isVisible(parsed)).toBe(visible);
    expect(() => validateSettingWrite(["notifications"], "notifications", notifications, parsed, true)).toThrow(expect.objectContaining({ code }));
  });

  it("requires both current write support and valid input, even for false values", () => {
    expect(isVisible(supported)).toBe(true);
    expect(() => validateSettingWrite([], "notifications", notifications, supported, true)).toThrow(expect.objectContaining({ code: "not_supported" }));
    expect(() => validateSettingWrite(["notifications"], "notifications", notifications, supported, false)).not.toThrow();
    expect(() => validateSettingWrite(["notifications"], "notifications", notifications, supported, "false")).toThrow(expect.objectContaining({ code: "bad_params" }));
  });

  it("rejects hidden values, invented reasons and raw backend fields", () => {
    for (const field of [
      { availability: "unknown", value: true }, { availability: "read_only", value: true },
      { availability: "unavailable", reason: "wyze://planted" }, { ...supported, token: "planted" },
    ]) expect(notifications.safeParse(field).success).toBe(false);
    expect(settingsSnapshot.safeParse({ ...snapshot, fields: { ...snapshot.fields, P1: true } }).success).toBe(false);
  });

  it("uses only the reported choices and integer steps on reads and writes", () => {
    const modes = image.shape.fields.shape.nightVision;
    const mode = modes.parse({ availability: "supported", value: "auto", choices: ["auto", "off"] });
    expect(modes.safeParse({ ...mode, choices: [] }).success).toBe(false);
    expect(modes.safeParse({ ...mode, choices: ["off"] }).success).toBe(false);
    expect(() => validateSettingWrite(["night_vision"], "night_vision", modes, mode, "on")).toThrow(expect.objectContaining({ code: "bad_params" }));
    const slider = integerSetting.parse({ availability: "supported", value: 7, min: 1, max: 9, step: 2 });
    for (const value of [0, 2, 7.5, 11]) {
      expect(() => validateSettingWrite(["motion_detection"], "motion_detection", integerSetting, slider, value)).toThrow(expect.objectContaining({ code: "bad_params" }));
    }
    expect(integerSetting.safeParse({ ...slider, step: 0 }).success).toBe(false);
    expect(integerSetting.safeParse({ ...slider, min: 10 }).success).toBe(false);
  });

  it("keeps rule and lighting triggers separate from the event feed", () => {
    expect(SETTING_EVENT_TYPES).toEqual(["person", "friendly_face", "pet", "vehicle", "package", "other_motion", "sound"]);
    expect(EVENT_TYPES).toEqual(["motion", "sound", "person", "vehicle", "pet", "package", "other"]);
  });
});

describe("existing settings commands", () => {
  it("retains the three surfaces, the camera summary and the confirmed notification toggle shape", async () => {
    const id = "camera.notifications.set";
    expect(createRegistry().get(id)?.info).toMatchObject({ needs: "notifications", confirmsWhen: true, surfaces: ["ui", "cli", "mcp"] });
    const engine = demoEngine();
    const before = await runOk<CameraView>("camera.get", { camera }, engine);
    expect(before.settings.notifications).toBe(true);
    expect((await runErr(id, { camera, enabled: "off" }, engine)).code).toBe("bad_params");
    expect((await runErr(id, { camera: DEMO_IDS.shed, enabled: true }, engine)).code).toBe("not_supported");
    expect((await runErr(id, { camera, enabled: false }, engine)).code).toBe("needs_confirm");
    expect(await runOk(id, { camera, enabled: false, confirm: true }, engine)).toEqual({
      camera, name: "Driveway", setting: "notifications", value: false, message: "Notifications off for Driveway.",
    });
  });
});
