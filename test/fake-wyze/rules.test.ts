import { expect, it } from "vitest";
import { createWyzeBackend } from "../../src/core/brands/wyze/backend";
import { createEngine } from "../../src/core/engine";
import { PLAIN, settingsFixtures } from "./fixtures";
import { PATHS, startFakeWyze } from "./server";

it("withholds independent recording and matrix routes on the Wyze loopback backend", async () => {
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
    const expected = { mode: "all", motion: true, sound: true, record: [], notify: [] };
    const unsupported = { ok: false, error: { code: "not_supported" } };
    expect(await engine.execute("camera.settings.get", { camera, group: "rules" })).toMatchObject(unsupported);
    expect(await engine.execute("camera.rules.set", { camera, expected, value: { ...expected, motion: false }, confirm: true })).toMatchObject(unsupported);
    expect(fake.count(PATHS.setProperty)).toBe(0);
    expect(fake.count(PATHS.deviceInfo)).toBe(0);
  } finally {
    await fake.close();
  }
});
