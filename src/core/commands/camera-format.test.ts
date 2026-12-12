import { expect, it, vi } from "vitest";
import { auditEntry, type AuditEntry } from "../audit";
import { WYZE_CAPABILITIES } from "../brands/wyze/backend";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { createEngine, memorySettings } from "../engine";
import { BackendError } from "../errors";
import type { Storage } from "../settings-groups/camera-storage";
import { demoEngine, runErr, runOk } from "./testkit";

const id = DEMO_IDS.driveway;
const format = "camera.sd.format";
const params = { camera: "Driveway", cardRevision: 1, confirm: true };

function setup() {
  const backend = createDemoBackend();
  const dc = backend.world.camera(id);
  const apply = backend.formatSd!;
  const write = vi.spyOn(backend, "formatSd");
  const read = vi.spyOn(backend.settings!, "storage");
  const engine = demoEngine({ backend });
  return { backend, dc, engine, write, read, apply };
}

it("requires independent permission before confirmation, including for readable and recordable cards", async () => {
  const { backend, engine, write } = setup();
  expect(WYZE_CAPABILITIES).not.toContain("sd_format");
  const live = createEngine({ backends: [backend], host: { demo: false } });
  expect(live.commands().some(c => c.id === format)).toBe(false);
  expect((await runErr(format, params, live)).code).toBe("unknown_command");
  expect(engine.commands().find(c => c.id === format)).toMatchObject({ effect: "destructive", needs: "sd_format", access: "full" });
  for (const target of [DEMO_IDS.backyard, DEMO_IDS.shed]) {
    expect((await runErr(format, { camera: target, cardRevision: 2 }, engine)).code).toBe("not_supported");
  }
  const shared = createDemoBackend({ readOnlyCamera: id });
  const sharedEngine = demoEngine({ backend: shared });
  expect(await runOk("camera.sd.get", { camera: id }, sharedEngine)).toMatchObject({ fields: { status: { value: "ready" } } });
  expect((await runErr(format, params, sharedEngine)).code).toBe("not_supported");
  await expect(shared.formatSd!(shared.world.camera(id).camera, 1)).rejects.toMatchObject({ code: "not_supported" });
  expect(write).not.toHaveBeenCalled();
});

it("rejects invalid, unconfirmed, wrong-name, wrong-target and stale requests without writing", async () => {
  const { engine, write, dc } = setup();
  for (const change of [{ cardRevision: undefined }, { cardRevision: 0 }, { cardRevision: 1.5 }, { confirm: "yes" },
    { force: true }, { camera: "driveway" }, { camera: " Driveway" }, { camera: id }, { camera: "unknown" }]) {
    expect((await runErr(format, { ...params, ...change }, engine)).code).toBe("bad_params");
  }
  for (const confirm of [undefined, false]) {
    expect(await runErr(format, { ...params, confirm }, engine)).toMatchObject({ code: "needs_confirm", message: expect.stringContaining("Driveway") });
  }
  expect((await runErr(format, { ...params, camera: "Nursery" }, engine)).code).toBe("brand_error");
  dc.extras.sd = { ...dc.extras.sd! };
  expect((await runErr(format, params, engine)).code).toBe("brand_error");
  expect(write).not.toHaveBeenCalled();
});

it("uses the current local name and reads back a new revision once, preserving configuration and events", async () => {
  const { backend, write, read } = setup();
  const settings = memorySettings({ cameras: { [id]: { name: "Porch" } } });
  const engine = demoEngine({ backend, settings });
  const events = structuredClone(backend.world.fixtures().events);
  expect((await runErr(format, params, engine)).code).toBe("bad_params");
  const request = { ...params, camera: "Porch" };
  read.mockClear();
  const result = await runOk<Storage>(format, request, engine);
  expect(result.fields).toMatchObject({ freeMb: { value: 128000 }, enabled: { value: true }, mode: { value: "continuous" } });
  expect(result.fields.cardRevision).not.toMatchObject({ value: 1 });
  expect(read.mock.calls).toEqual([[id, { fresh: true, verify: true }], [id, { fresh: true, verify: true }]]);
  expect(backend.world.fixtures().events).toEqual(events);
  await runErr(format, request, engine);
  expect(write).toHaveBeenCalledTimes(1);
});

it("refuses offline, off, absent, full and unreadable cards", async () => {
  const { engine, dc, write } = setup();
  dc.camera.online = false;
  expect((await runErr(format, params, engine)).code).toBe("camera_offline");
  dc.camera.online = true;
  dc.camera.on = false;
  expect((await runErr(format, params, engine)).code).toBe("camera_offline");
  dc.camera.on = true;
  for (const sd of [null, { totalMb: 0, freeMb: 0 }, { totalMb: 64000, freeMb: 0 }]) {
    dc.extras.sd = sd;
    const { fields } = await runOk<Storage>("camera.sd.get", { camera: id }, engine);
    const cardRevision = "value" in fields.cardRevision ? fields.cardRevision.value : 1;
    expect((await runErr(format, { ...params, cardRevision }, engine)).code).toBe("brand_error");
  }
  expect(write).not.toHaveBeenCalled();
});

it.each(["card", "camera", "capability", "account", "reset"])("checks the %s again immediately before mutation", async change => {
  const { engine, backend, dc, write, apply } = setup();
  write.mockImplementationOnce(async (...args) => {
    if (change === "card") dc.extras.sd = { ...dc.extras.sd! };
    if (change === "camera") dc.camera = { ...dc.camera };
    if (change === "capability") dc.camera.capabilities = dc.camera.capabilities.filter(c => c !== "sd_format");
    if (change === "account") { await backend.logout(); await backend.login({ email: "other@example.com" }); }
    if (change === "reset") backend.setScenario("default");
    return apply(...args);
  });
  await runErr(format, params, engine);
  expect(backend.extras(id).sd?.freeMb).toBe(41300);
});

it.each(["cli", "mcp"] as const)("rechecks %s settings and a stricter host after the fresh read", async surface => {
  const { backend, write, read } = setup();
  const settings = memorySettings({ cliAccess: "full", mcpAccess: "full" });
  let blocked = false;
  const engine = demoEngine({ backend, surface, settings, authorize: async () => blocked ? "Revoked" : null });
  const snapshot = await runOk<Storage>("camera.sd.get", { camera: id }, engine);
  read.mockImplementationOnce(async () => { blocked = true; return snapshot; });
  expect((await runErr(format, params, engine)).code).toBe("access_denied");
  blocked = false;
  read.mockImplementationOnce(async () => {
    await settings.update({ cliAccess: "changes", mcpAccess: "changes" });
    return snapshot;
  });
  expect((await runErr(format, params, engine)).code).toBe("access_denied");
  for (const level of ["changes", "read", "off"] as const) {
    await settings.update({ cliAccess: level, mcpAccess: level });
    expect((await runErr(format, params, engine)).code).toBe("access_denied");
  }
  expect(write).not.toHaveBeenCalled();
});

it("never replays a lost response and withholds raw errors, malformed snapshots and media", async () => {
  const { backend, read, write, apply } = setup();
  const log: AuditEntry[] = [];
  const engine = createEngine({ backends: [backend], surface: "cli", onExecuted: async record => { log.push(auditEntry(record)); } });
  const before = await runOk<Storage>("camera.sd.get", { camera: id }, engine);
  for (const change of [{ camera: "wrong" }, { stale: true }, { token: "wyze://planted" }]) {
    read.mockResolvedValueOnce({ ...before, ...change });
    await runErr(format, params, engine);
  }
  expect(write).not.toHaveBeenCalled();
  write.mockImplementationOnce(async (...args) => {
    await apply(...args);
    throw new BackendError("network_error", "wyze://planted");
  });
  const error = await runErr(format, params, engine);
  expect(error.detail?.setting).toEqual({ state: "unverified", reason: "timeout" });
  const actual = await runOk<Storage>("camera.sd.get", { camera: id }, engine);
  expect(actual.fields.freeMb).toMatchObject({ value: 128000 });
  expect(JSON.stringify({ error, log, actual })).not.toMatch(/planted|mimeType|thumbnail|clipUrl/);
  expect(write).toHaveBeenCalledTimes(1);
});

it("rejects a false success and a replacement during verification without automatic replay", async () => {
  for (const replace of [false, true]) {
    const { dc, engine, write, apply } = setup();
    write.mockImplementationOnce(async (...args) => {
      if (!replace) return 1;
      const revision = await apply(...args);
      dc.extras.sd = { ...dc.extras.sd! };
      return revision;
    });
    expect((await runErr(format, params, engine)).detail?.setting).toMatchObject({ state: "unverified" });
    expect(write).toHaveBeenCalledTimes(1);
  }
});
