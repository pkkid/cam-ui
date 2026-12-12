import { expect, it } from "vitest";
import { createWyzeBackend } from "../../src/core/brands/wyze/backend";
import { createEngine } from "../../src/core/engine";
import { PLAIN, settingsFixtures } from "./fixtures";
import { PATHS, startFakeWyze } from "./server";

it("withholds unverified Pan settings on a loopback Pan v3", async () => {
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
    const camera = "Nursery";
    const nursery = (await backend.cameras({ connectionsOnly: true })).find(c => c.name === camera);
    expect(nursery?.capabilities.filter(c => c.startsWith("ptz"))).toEqual(["ptz"]);
    const expected = "0".repeat(64);
    const unsupported = { ok: false, error: { code: "not_supported" } };
    expect(await engine.execute("camera.settings.get", { camera, group: "pan" })).toMatchObject(unsupported);
    for (const [id, params] of [
      ["camera.ptz_tracking.set", { enabled: true }],
      ["camera.ptz_speed.set", { speed: 5 }],
      ["camera.ptz_home_position.set", { position: "Door" }],
      ["camera.ptz_scan.set", { enabled: true, confirm: true }],
      ["camera.ptz.reset", { confirm: true }],
    ] as const) {
      expect(await engine.execute(id, { camera, expected, ...params })).toMatchObject(unsupported);
    }
    expect(fake.count(PATHS.setProperty)).toBe(0);
    expect(fake.count(PATHS.deviceInfo)).toBe(0);
  } finally {
    await fake.close();
  }
});
