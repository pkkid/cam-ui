import { expect, it } from "vitest";
import { createWyzeBackend } from "../../src/core/brands/wyze/backend";
import { runErr, runOk } from "../../src/core/commands/testkit";
import { createEngine } from "../../src/core/engine";
import type { CameraView } from "../../src/core/model";
import { PLAIN } from "./fixtures";
import { PATHS, startFakeWyze } from "./server";

it("keeps both Wyze doorbells guidance-only even with push support and never sends a property or action", async () => {
  const fake = await startFakeWyze();
  try {
    let data: Record<string, unknown> | null = null;
    const backend = createWyzeBackend({
      hosts: fake.hosts,
      secrets: {
        load: async () => data,
        save: async next => { data = structuredClone(next); return "memory"; },
        clear: async () => { data = null; },
        storage: async () => "memory",
      },
    });
    const engine = createEngine({ backends: [backend] });
    const { email, password, keyId, apiKey } = PLAIN;
    await runOk("auth.login.start", { brand: backend.brand, fields: { email, password, keyId, apiKey } }, engine);
    const cameras = await runOk<CameraView[]>("camera.list", {}, engine);
    for (const model of ["HL_DB2", "WYZEDB3"]) {
      const door = cameras.find(c => c.model === model)!;
      expect(door.guidance?.doorbell).toEqual(model === "HL_DB2" ? ["calls"] : ["calls", "quick_responses"]);
      expect(door.capabilities).toContain("notifications");
      for (const cap of ["power", "chime", "ring_notifications"]) expect(door.capabilities).not.toContain(cap);
      const camera = door.id;
      expect((await runErr("camera.settings.get", { camera, group: "doorbell" }, engine)).code).toBe("not_supported");
      expect((await runErr("camera.ring_notifications.set", { camera, enabled: false, expected: true, confirm: true }, engine)).code).toBe("not_supported");
      expect((await runErr("camera.chime.set", { camera, type: "off", expected: "mechanical", confirm: true }, engine)).code).toBe("not_supported");
      expect((await runErr("camera.off", { camera, confirm: true }, engine)).code).toBe("not_supported");
      expect((await runErr("camera.on", { camera }, engine)).code).toBe("not_supported");
    }
    expect(fake.count(PATHS.setProperty)).toBe(0);
    expect(fake.count(PATHS.runAction)).toBe(0);
  } finally {
    await fake.close();
  }
});
