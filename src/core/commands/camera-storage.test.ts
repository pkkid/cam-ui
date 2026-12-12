import { expect, it, vi } from "vitest";
import { accessControl } from "../access";
import { auditEntry, type AuditEntry } from "../audit";
import { WYZE_CAPABILITIES } from "../brands/wyze/backend";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { createEngine, memorySettings } from "../engine";
import { BackendError } from "../errors";
import type { SettingsSnapshot } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import { valuesOf } from "../settings-groups/camera-rules";
import type { Storage } from "../settings-groups/camera-storage";
import { demoEngine, runErr, runOk } from "./testkit";

const camera = DEMO_IDS.driveway;
const get = "camera.sd.get";
const set = "camera.sd_recording.set";
const expected = { enabled: true, mode: "continuous", cardRevision: 1 };
const off = { camera, expected, enabled: false, mode: "continuous", confirm: true };
const events = { ...off, enabled: true, mode: "events_only" };

function fixture() {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  const read = vi.spyOn(backend.settings!, "storage");
  const dispatch = backend.setSdRecording!;
  const write = vi.spyOn(backend, "setSdRecording");
  return { backend, engine, read, write, dispatch, dc: backend.world.camera(camera) };
}

it("shares one typed storage reader, confirms reductions and leaves events and alerts alone", async () => {
  const { engine, read, write, dc, backend } = fixture();
  const settings = structuredClone(dc.camera.settings);
  const feed = structuredClone(backend.world.fixtures().events);
  const initial = await runOk<Storage>(get, { camera }, engine);
  expect(initial).toMatchObject({
    camera, group: "storage", fields: { status: { value: "ready" }, totalMb: { value: 128000 }, freeMb: { value: 41300 },
      enabled: { value: true }, mode: { value: "continuous", choices: ["continuous", "events_only"] } },
  });
  expect(await runOk("camera.settings.get", { camera, group: "storage" }, engine)).toMatchObject({ fields: initial.fields });
  for (const change of [off, events]) {
    expect(await runErr(set, { ...change, confirm: false }, engine)).toMatchObject({ code: "needs_confirm", message: expect.stringContaining("Driveway") });
  }
  expect(write).not.toHaveBeenCalled();
  expect(await runOk(set, events, engine)).toMatchObject({ fields: { mode: { value: "events_only" } } });
  expect(read.mock.calls.slice(-2)).toEqual(Array(2).fill([camera, { fresh: true, verify: true }]));
  const restore = { ...events, expected: { ...expected, mode: "events_only" }, mode: "continuous", confirm: false };
  await runOk(set, restore, engine);
  expect(await runOk(set, off, engine)).toMatchObject({ fields: { enabled: { value: false } } });
  await runOk(set, { ...off, enabled: true, expected: { ...expected, enabled: false }, confirm: false }, engine);
  expect(write).toHaveBeenCalledTimes(4);
  expect(dc.camera.settings).toEqual(settings);
  expect(backend.world.fixtures().events).toEqual(feed);
});

it("preserves independent event recording and notification choices across local recording edits", async () => {
  const { engine, backend } = fixture();
  const rules = async () => {
    const snapshot = await runOk<SettingsSnapshot<"rules">>("camera.settings.get", { camera, group: "rules", fresh: true }, engine);
    return valuesOf(snapshot.fields);
  };
  const value = { motion: true, sound: true, mode: "smart", record: ["vehicle"], notify: ["person", "sound"] };
  await runOk("camera.rules.set", { camera, expected: await rules(), value, confirm: true }, engine);
  const writer = vi.spyOn(backend, "setRules");
  for (const change of [events, { ...off, mode: "events_only", expected: { ...expected, mode: "events_only" } }]) {
    await runOk(set, change, engine);
    expect(await rules()).toEqual(value);
  }
  expect(writer).not.toHaveBeenCalled();
});

it("rejects invalid, unsupported, offline and read-only targets without writes", async () => {
  const { engine, write } = fixture();
  expect(WYZE_CAPABILITIES).not.toContain("sd_card");
  expect(WYZE_CAPABILITIES).not.toContain("sd_recording");
  for (const params of [{}, { camera, fresh: true }, { camera: "missing" }]) expect((await runErr(get, params, engine)).code).toBe("bad_params");
  for (const params of [{ enabled: "no" }, { expected: {} }, { mode: "anything" }, { format: true }]) {
    expect((await runErr(set, { ...off, ...params }, engine)).code).toBe("bad_params");
  }
  expect((await runErr(get, { camera: DEMO_IDS.shed }, engine)).code).toBe("not_supported");
  expect((await runErr(set, { ...off, camera: DEMO_IDS.shed }, engine)).code).toBe("not_supported");
  expect((await runErr(set, { ...off, camera: DEMO_IDS.garage }, engine)).code).toBe("camera_offline");
  expect(write).not.toHaveBeenCalled();
  const shared = demoEngine({ backend: createDemoBackend({ readOnlyCamera: camera }) });
  expect(await runOk(get, { camera }, shared)).toMatchObject({ fields: { enabled: { availability: "read_only" } } });
  expect((await runErr(set, off, shared)).code).toBe("not_supported");
});

it.each([
  ["absent", null], ["unreadable", { totalMb: 0, freeMb: 0 }], ["full", { totalMb: 64000, freeMb: 0 }],
] as const)("reports %s without inventing capacity or allowing edits", async (status, card) => {
  const { engine, dc, write } = fixture();
  dc.extras.sd = card;
  const { fields } = await runOk<Storage>(get, { camera }, engine);
  expect(fields.status).toMatchObject({ value: status });
  if (status === "full") expect(fields).toMatchObject({ freeMb: { value: 0 }, enabled: { availability: "read_only" } });
  else expect(fields).toMatchObject({ totalMb: { availability: "unknown" }, freeMb: { availability: "unknown" } });
  expect((await runErr(set, off, engine)).code).toBe("brand_error");
  expect(write).not.toHaveBeenCalled();
});

it("rejects swapped cards of equal capacity, stale editors, different cameras and lost capabilities", async () => {
  const { engine, dc, write, backend } = fixture();
  await runOk(get, { camera }, engine);
  expect((await runErr(set, { ...off, camera: DEMO_IDS.backyard }, engine)).code).toBe("brand_error");
  const saves = await Promise.all([engine.execute(set, events), engine.execute(set, off)]);
  expect(saves.map(s => s.ok)).toEqual([true, false]);
  dc.extras.sd = { ...dc.extras.sd! };
  expect((await runErr(set, off, engine)).message).toContain("card changed");
  backend.setScenario("default");
  expect((await runErr(set, off, engine)).message).toContain("card changed");
  const target = backend.world.camera(camera).camera;
  target.capabilities = target.capabilities.filter(c => c !== "sd_recording");
  expect((await runErr(set, off, engine)).code).toBe("not_supported");
  expect(write).toHaveBeenCalledTimes(1);
});

it("validates again at dispatch and rejects a replacement during verification", async () => {
  const { engine, write, dispatch, dc } = fixture();
  write.mockImplementationOnce(async (...args) => {
    dc.extras.sd = { ...dc.extras.sd! };
    await dispatch(...args);
  });
  expect((await runErr(set, off, engine)).message).toContain("card changed");
  expect(await runOk(get, { camera }, engine)).toMatchObject({ fields: { enabled: { value: true } } });
  const snapshot = await runOk<Storage>(get, { camera }, engine);
  write.mockImplementationOnce(async () => { dc.extras.sd = { ...dc.extras.sd! }; });
  const swap = { ...off, expected: { ...expected, cardRevision: "value" in snapshot.fields.cardRevision ? snapshot.fields.cardRevision.value : 0 } };
  expect((await runErr(set, swap, engine)).detail?.setting).toMatchObject({ state: "unverified" });
  expect(write).toHaveBeenCalledTimes(2);
});

it("bounds readback after a false success and never retries on timeout, session loss or a paused budget", async () => {
  const { engine, read, write, backend } = fixture();
  vi.useFakeTimers();
  try {
    write.mockResolvedValueOnce(undefined);
    const result = engine.execute(set, events);
    await vi.advanceTimersByTimeAsync(WRITE_SETTLE_SEC * 1000);
    expect(await result).toMatchObject({ ok: false, error: { message: expect.stringContaining("Continuous") } });
    expect(read).toHaveBeenCalledTimes(3);
    backend.canRecheckSettings = async () => false;
    write.mockResolvedValueOnce(undefined);
    await runErr(set, off, engine);
    expect(read).toHaveBeenCalledTimes(5);
    write.mockRejectedValueOnce(new BackendError("network_error", "Timeout"));
    expect((await runErr(set, off, engine)).detail?.setting).toEqual({ state: "unverified", reason: "timeout" });
    write.mockImplementationOnce(() => backend.logout());
    expect((await runErr(set, events, engine)).code).toBe("not_signed_in");
    expect(write).toHaveBeenCalledTimes(4);
    expect(read).toHaveBeenCalledTimes(8);
  } finally {
    vi.useRealTimers();
  }
});

it("withholds wrong, stale, malformed and secret-bearing results across the command and audit boundaries", async () => {
  const { backend, read, write } = fixture();
  const log: AuditEntry[] = [];
  const engine = createEngine({ backends: [backend], onExecuted: async e => { log.push(auditEntry(e)); } });
  const before = await runOk<Storage>(get, { camera }, engine);
  for (const extra of [{ camera: "other" }, { stale: true }, { token: "wyze://planted" },
    { fields: { ...before.fields, freeMb: { ...before.fields.freeMb, value: 999999 } } }]) {
    read.mockResolvedValueOnce({ ...before, ...extra } as Storage);
    const err = await runErr(set, off, engine);
    expect(err.code).toBe("brand_error");
    expect(JSON.stringify(err)).not.toContain("planted");
  }
  await runErr(set, { ...off, expected: { ...expected, token: "wyze://planted" } }, engine);
  expect(JSON.stringify(log)).not.toContain("planted");
  expect(write).not.toHaveBeenCalled();
});

it.each(["cli", "mcp"] as const)("honors %s access before reading or writing", async surface => {
  const { backend, read, write } = fixture();
  const settings = memorySettings({ cliAccess: "off", mcpAccess: "off" });
  const { authorize } = accessControl(settings, surface);
  const engine = demoEngine({ backend, settings, surface, authorize });
  expect((await runErr(get, { camera }, engine)).code).toBe("access_denied");
  await settings.update({ cliAccess: "read", mcpAccess: "read" });
  expect((await runErr(set, events, engine)).code).toBe("access_denied");
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("reports partial application and the observed mode without retrying the edit", async () => {
  const { backend, engine, write, dispatch } = fixture();
  backend.canRecheckSettings = async () => false;
  write.mockImplementationOnce(async (id, baseline, next) => dispatch(id, baseline, { ...next, mode: "continuous" }));
  const error = await runErr(set, { ...events, enabled: false }, engine);
  expect(error.message).toContain("off with Continuous");
  expect(error.detail?.setting).toEqual({ state: "unverified", reason: "partial" });
  expect(write).toHaveBeenCalledTimes(1);
});
