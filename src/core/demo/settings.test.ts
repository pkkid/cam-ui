import { describe, expect, it, vi } from "vitest";
import { demoEngine, runErr, runOk } from "../commands/testkit";
import { createDemoBackend } from "./backend";
import { DEMO_IDS } from "./fixtures";

const camera = DEMO_IDS.driveway;
const fresh = { fresh: true };
const toggle = "camera.notifications.set";

describe("demo settings", () => {
  it("reads current values from both property and session writes, including false, then resets", async () => {
    let now = Date.UTC(2026, 11, 11);
    const backend = createDemoBackend({ clock: () => now });
    const engine = demoEngine({ backend });
    const readers = backend.settings!;
    const before = await readers.alerts!(camera, { fresh: false });
    expect(before).toEqual({
      camera, group: "alerts", readAt: new Date(now).toISOString(), stale: false,
      fields: { notifications: { availability: "supported", value: true } },
    });
    const write = vi.spyOn(backend, "setProperty");
    expect((await runErr(toggle, { camera, enabled: "no" }, engine)).code).toBe("bad_params");
    expect((await runErr(toggle, { camera, enabled: false }, engine)).code).toBe("needs_confirm");
    const denied = demoEngine({ backend, surface: "mcp", authorize: async () => "Read only" });
    expect((await runErr(toggle, { camera, enabled: true }, denied)).code).toBe("access_denied");
    expect(write).not.toHaveBeenCalled();

    now += 1000;
    await runOk(toggle, { camera, enabled: false, confirm: true }, engine);
    expect(write).toHaveBeenCalledTimes(1);
    expect(await readers.alerts!(camera, fresh)).toMatchObject({
      readAt: new Date(now).toISOString(), fields: { notifications: { value: false } },
    });
    expect(before.fields.notifications).toMatchObject({ value: true });
    await runOk("camera.logo.set", { camera, enabled: false }, engine);
    expect((await readers.image!(camera, fresh)).fields).toMatchObject({
      logo: { value: false }, nightVision: { value: "auto", choices: ["auto", "on", "off"] },
    });
    backend.setScenario("default");
    expect((await readers.alerts!(camera, fresh)).fields).toEqual(before.fields);
    expect((await readers.image!(camera, fresh)).fields.logo).toMatchObject({ value: true });
  });

  it("distinguishes model support, a disappearing setting, offline and signed out", async () => {
    const backend = createDemoBackend();
    const readers = backend.settings!;
    expect((await readers.detection!(DEMO_IDS.nursery, fresh)).fields.motionDetection).toEqual({ availability: "supported", value: true });
    expect((await readers.image!(DEMO_IDS.frontDoor, fresh)).fields.flipped).toEqual({ availability: "unsupported" });
    expect((await readers.lights!(DEMO_IDS.backyard, fresh)).fields).toEqual({
      spotlight: { availability: "unsupported" }, floodlight: { availability: "supported", value: false },
    });
    await expect(readers.lights!(DEMO_IDS.frontDoor, fresh)).rejects.toMatchObject({ code: "not_supported" });
    await expect(readers.alerts!(DEMO_IDS.shed, fresh)).rejects.toMatchObject({ code: "not_supported" });
    for (const id of [DEMO_IDS.garage, DEMO_IDS.livingRoom]) {
      expect((await readers.alerts!(id, fresh)).fields.notifications).toEqual({ availability: "unavailable", reason: "offline" });
    }
    const current = backend.world.camera(camera).camera;
    current.capabilities = current.capabilities.filter((c) => c !== "notifications");
    await expect(readers.alerts!(camera, fresh)).rejects.toMatchObject({ code: "not_supported" });
    await expect(readers.alerts!("missing", fresh)).rejects.toMatchObject({ code: "bad_params" });
    await backend.logout();
    await expect(readers.alerts!(camera, fresh)).rejects.toMatchObject({ code: "not_signed_in" });
  });

  it("allows a shared camera to be read without granting changes or leaking into another demo", async () => {
    const backend = createDemoBackend({ readOnlyCamera: camera });
    const engine = demoEngine({ backend });
    const write = vi.spyOn(backend, "setProperty");
    expect((await backend.settings!.alerts!(camera, fresh)).fields.notifications).toEqual({
      availability: "read_only", reason: "permission", value: true,
    });
    expect((await runErr(toggle, { camera, enabled: false, confirm: true }, engine)).code).toBe("not_supported");
    expect(write).not.toHaveBeenCalled();
    expect((await createDemoBackend().settings!.alerts!(camera, fresh)).fields.notifications.availability).toBe("supported");
  });
});
