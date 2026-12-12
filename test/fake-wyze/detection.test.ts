import { expect, it } from "vitest";
import { createWyzeBackend } from "../../src/core/brands/wyze/backend";
import { createEngine } from "../../src/core/engine";
import { PLAIN, settingsFixtures } from "./fixtures";
import { PATHS, startFakeWyze } from "./server";

it("withholds unverified detection routes even on a fake with the coupled motion master", async () => {
  const fake = await startFakeWyze(settingsFixtures());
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
    expect(await engine.execute("auth.login.start", { brand: backend.brand, fields: { email, password, keyId, apiKey } })).toMatchObject({ ok: true });
    const camera = "Hallway";
    expect(await engine.execute("camera.settings.get", { camera, group: "detection" })).toMatchObject({
      ok: true, result: { fields: { motionDetection: { availability: "supported" }, motionWarning: { availability: "unknown" } } },
    });
    for (const [id, params] of [
      ["motion_sensitivity.set", { expected: 64, value: 68 }],
      ["sound_sensitivity.set", { expected: 35, value: 50 }],
      ["motion_tagging.set", { expected: true, enabled: false }],
      ["motion_warning.enable", { expected: false, confirm: true }],
      ["motion_warning.disable", { expected: true }],
      ["warning_sound.set", { expected: "voice", sound: "tone" }],
    ] as const) {
      expect(await engine.execute(`camera.${id}`, { camera, ...params })).toMatchObject({ ok: false, error: { code: "not_supported" } });
    }
    expect(fake.count(PATHS.setProperty)).toBe(0);
  } finally {
    await fake.close();
  }
});
