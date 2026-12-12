import { describe, expect, it, vi } from "vitest";
import { demoEngine, runErr, runOk } from "../commands/testkit";
import type { SettingsSnapshot } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import { createDemoBackend } from "./backend";
import { DEMO_IDS } from "./fixtures";

const camera = DEMO_IDS.driveway;
const fresh = { fresh: true };
const toggle = "camera.notifications.set";
const get = "camera.settings.get";
const alerts = { camera, group: "alerts" };
const off = { camera, enabled: false, expected: true, confirm: true };

describe("demo settings", () => {
  it("reads current values from both property and session writes, including false, then resets", async () => {
    let now = Date.UTC(2026, 11, 11);
    const backend = createDemoBackend({ clock: () => now });
    const engine = demoEngine({ backend });
    const readers = backend.settings!;
    const read = vi.spyOn(readers, "alerts");
    const before = await runOk<SettingsSnapshot<"alerts">>(get, alerts, engine);
    expect(read).toHaveBeenCalledWith(camera, { fresh: false });
    expect(before).toEqual({
      camera, group: "alerts", readAt: new Date(now).toISOString(), stale: false,
      fields: {
        notifications: { availability: "supported", value: true },
        smokeAlarm: { availability: "supported", value: true },
        coAlarm: { availability: "supported", value: true },
      },
    });
    const write = vi.spyOn(backend, "setProperty");
    expect((await runErr(toggle, { camera, enabled: "no" }, engine)).code).toBe("bad_params");
    expect((await runErr(toggle, { camera, enabled: false }, engine)).code).toBe("needs_confirm");
    const denied = demoEngine({ backend, surface: "mcp", authorize: async () => "Read only" });
    expect((await runErr(toggle, { camera, enabled: true }, denied)).code).toBe("access_denied");
    expect(write).not.toHaveBeenCalled();

    now += 1000;
    await runOk(toggle, off, engine);
    expect(write).toHaveBeenCalledTimes(1);
    expect(read.mock.calls.slice(1)).toEqual([
      [camera, { fresh: true, verify: true }],
      [camera, { fresh: true, verify: true }],
    ]);
    expect(await runOk(get, { ...alerts, fresh: true }, engine)).toMatchObject({
      readAt: new Date(now).toISOString(), fields: { notifications: { value: false } },
    });
    expect(read).toHaveBeenLastCalledWith(camera, { fresh: true });
    expect((await runErr(toggle, off, engine)).detail?.setting).toEqual({ state: "conflict", actual: false });
    expect(write).toHaveBeenCalledTimes(1);
    expect(before.fields.notifications).toMatchObject({ value: true });
    await runOk("camera.logo.set", { camera, enabled: false }, engine);
    expect((await runOk<SettingsSnapshot<"image">>(get, { camera, group: "image" }, engine)).fields).toMatchObject({
      logo: { value: false }, nightVision: { value: "auto", choices: ["auto", "on", "off"] },
    });
    backend.setScenario("default");
    expect((await readers.alerts!(camera, fresh)).fields).toEqual(before.fields);
    expect((await readers.image!(camera, fresh)).fields.logo).toMatchObject({ value: true });
  });

  it("rechecks an acknowledged but unchanged demo edit once without sending it again", async () => {
    vi.useFakeTimers();
    try {
      const backend = createDemoBackend();
      const engine = demoEngine({ backend });
      const write = vi.spyOn(backend, "setProperty").mockResolvedValueOnce(undefined);
      const read = vi.spyOn(backend.settings!, "alerts");
      const pending = engine.execute(toggle, off);
      await vi.advanceTimersByTimeAsync(WRITE_SETTLE_SEC * 1000);
      expect(await pending).toMatchObject({ ok: false, error: { detail: { setting: { state: "mismatch", actual: true } } } });
      expect(write).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("verifies motion through the Pan reader and leaves floodlight settings independent", async () => {
    const backend = createDemoBackend();
    const engine = demoEngine({ backend });
    const pan = DEMO_IDS.nursery;
    const set = "camera.motion_detection.set";
    expect((await runErr(set, { ...off, camera: pan, confirm: false }, engine)).code).toBe("needs_confirm");
    await runOk(set, { camera: pan, enabled: false, confirm: true }, engine);
    expect(await runOk(get, { camera: pan, group: "detection" }, engine)).toMatchObject({
      camera: pan, fields: { motionDetection: { availability: "supported", value: false } },
    });
    await runOk(set, { camera: pan, enabled: true, expected: false }, engine);
    expect(await runOk(get, { camera: DEMO_IDS.backyard, group: "lights" }, engine)).toMatchObject({
      fields: { floodlight: { availability: "supported", value: false } },
    });
    expect((await runErr(get, { camera: DEMO_IDS.frontDoor, group: "lights" }, engine)).code).toBe("not_supported");
  });

  it("distinguishes model support, a disappearing setting, offline and signed out", async () => {
    const backend = createDemoBackend();
    const readers = backend.settings!;
    expect((await readers.detection!(DEMO_IDS.nursery, fresh)).fields.motionDetection).toEqual({ availability: "supported", value: true });
    expect((await readers.image!(DEMO_IDS.frontDoor, fresh)).fields.flipped).toEqual({ availability: "unsupported" });
    expect((await readers.lights!(DEMO_IDS.backyard, fresh)).fields).toMatchObject({
      spotlight: { availability: "unsupported" }, floodlight: { availability: "supported", value: false },
    });
    await expect(readers.lights!(DEMO_IDS.frontDoor, fresh)).rejects.toMatchObject({ code: "not_supported" });
    await expect(readers.alerts!(DEMO_IDS.shed, fresh)).rejects.toMatchObject({ code: "not_supported" });
    for (const id of [DEMO_IDS.garage, DEMO_IDS.livingRoom]) {
      expect((await readers.alerts!(id, fresh)).fields.notifications).toEqual({ availability: "unavailable", reason: "offline" });
    }
    const current = backend.world.camera(camera).camera;
    current.capabilities = current.capabilities.filter((c) => c !== "notifications");
    expect((await readers.alerts!(camera, fresh)).fields.notifications.availability).toBe("unsupported");
    current.capabilities = current.capabilities.filter((c) => c !== "smoke_alarm" && c !== "co_alarm");
    await expect(readers.alerts!(camera, fresh)).rejects.toMatchObject({ code: "not_supported" });
    await expect(readers.alerts!("missing", fresh)).rejects.toMatchObject({ code: "bad_params" });
    await backend.logout();
    await expect(readers.alerts!(camera, fresh)).rejects.toMatchObject({ code: "not_signed_in" });
  });

  it("allows a shared camera to be read without granting changes or leaking into another demo", async () => {
    const backend = createDemoBackend({ readOnlyCamera: camera });
    const engine = demoEngine({ backend });
    const write = vi.spyOn(backend, "setProperty");
    expect((await runOk<SettingsSnapshot<"alerts">>(get, alerts, engine)).fields.notifications).toEqual({
      availability: "read_only", reason: "permission", value: true,
    });
    expect((await runErr(toggle, { camera, enabled: false, confirm: true }, engine)).code).toBe("not_supported");
    expect(write).not.toHaveBeenCalled();
    expect((await createDemoBackend().settings!.alerts!(camera, fresh)).fields.notifications.availability).toBe("supported");
  });
});
