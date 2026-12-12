import { expect, it, vi } from "vitest";
import { accessControl } from "../access";
import { auditEntry, type AuditEntry } from "../audit";
import { createDemoBackend, createDemoStreams, DEMO_IDS } from "../demo";
import { createEngine, memorySettings } from "../engine";
import { BackendError } from "../errors";
import type { SettingsSnapshot } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import type { Doorbell } from "../settings-groups/camera-doorbell";
import { demoEngine, runErr, runOk } from "./testkit";

const camera = DEMO_IDS.frontDoor;
const get = "camera.settings.get";
const group = { camera, group: "doorbell" };
const ring = "camera.ring_notifications.set";
const chime = "camera.chime.set";
const mute = { camera, enabled: false, expected: true };
const silence = { camera, type: "off", expected: "mechanical" };

function fixture() {
  const backend = createDemoBackend();
  const streams = createDemoStreams(backend);
  const engine = demoEngine({ backend, streams });
  const read = vi.spyOn(backend.settings!, "doorbell");
  const dispatch = backend.setDoorbell!;
  const write = vi.spyOn(backend, "setDoorbell");
  const dc = backend.world.camera(camera);
  return { backend, engine, dc, read, write, dispatch, streams };
}

for (const [id, params, bad, expected] of [
  [ring, mute, { enabled: "false" }, { ringNotifications: { value: false } }],
  [chime, silence, { type: "test" }, { chime: { value: "off" } }],
] as const) {
  it(`${id} enforces validation, access, capability, confirmation and a fresh baseline`, async () => {
    const { backend, engine, write, read } = fixture();
    for (const extra of [bad, { expected: undefined }, { testRing: true }, { camera: "missing" }]) {
      expect((await runErr(id, { ...params, ...extra }, engine)).code).toBe("bad_params");
    }
    for (const surface of ["cli", "mcp"] as const) {
      const settings = memorySettings({ cliAccess: "read", mcpAccess: "read" });
      const { authorize } = accessControl(settings, surface);
      expect((await runErr(id, params, demoEngine({ backend, surface, settings, authorize }))).code).toBe("access_denied");
    }
    expect((await runErr(id, { ...params, camera: DEMO_IDS.driveway }, engine)).code).toBe("not_supported");
    const shared = demoEngine({ backend: createDemoBackend({ readOnlyCamera: camera }) });
    expect((await runErr(id, params, shared)).code).toBe("not_supported");
    expect(await runErr(id, { ...params, confirm: false }, engine)).toMatchObject({ code: "needs_confirm", message: expect.stringContaining("Front door") });
    expect(write).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    const confirmed = { ...params, confirm: true };
    const [saved, stale] = await Promise.all([engine.execute(id, confirmed), engine.execute(id, confirmed)]);
    expect(saved).toMatchObject({ ok: true, result: { camera, fields: expected } });
    expect(stale).toMatchObject({ ok: false, error: { message: expect.stringContaining("changed") } });
    expect(read.mock.calls).toEqual(Array(3).fill([camera, { fresh: true, verify: true }]));
    expect(write).toHaveBeenCalledTimes(1);
  });
}

it("offers only the installed chime, resets with demo, and never rings, dials, talks or touches power", async () => {
  const { engine, backend, dc, streams, write } = fixture();
  const action = vi.spyOn(backend, "runAction");
  const property = vi.spyOn(backend, "setProperty");
  const connect = vi.spyOn(streams, "connect");
  const talk = vi.spyOn(streams, "talk");
  const expected = { fields: { chime: { choices: ["mechanical", "off"], value: "mechanical" } } };
  expect(await runOk(get, group, engine)).toMatchObject(expected);
  expect((await runErr(get, { ...group, camera: DEMO_IDS.shed }, engine)).code).toBe("not_supported");
  expect((await runErr(chime, { ...silence, type: "digital" }, engine)).code).toBe("bad_params");
  for (const id of ["camera.on", "camera.off"]) expect((await runErr(id, { camera }, engine)).code).toBe("not_supported");
  expect(write).not.toHaveBeenCalled();
  await runOk(chime, { ...silence, confirm: true }, engine);
  dc.extras.doorbell!.installed = "digital";
  expect((await runErr(chime, { camera, type: "mechanical", expected: "off" }, engine)).code).toBe("bad_params");
  expect(await runOk(chime, { camera, type: "digital", expected: "off" }, engine))
    .toMatchObject({ fields: { chime: { choices: ["digital", "off"], value: "digital" } } });
  backend.setScenario("default");
  expect(await runOk(get, group, engine)).toMatchObject(expected);
  expect(write).toHaveBeenCalledTimes(2);
  for (const spy of [action, property, connect, talk]) expect(spy).not.toHaveBeenCalled();
});

it("preserves the stored press preference when push is paused and never edits recording or event alerts", async () => {
  const { engine, backend } = fixture();
  const rules = async () => (await runOk<SettingsSnapshot<"rules">>(get, { camera, group: "rules" }, engine)).fields;
  const before = await rules();
  const property = vi.spyOn(backend, "setProperty");
  const events = vi.spyOn(backend, "setRules");
  await runOk(ring, { ...mute, confirm: true }, engine);
  expect(await runOk(get, { camera, group: "alerts" }, engine)).toMatchObject({ fields: { notifications: { value: true } } });
  await runOk("camera.notifications.set", { ...mute, confirm: true }, engine);
  await runOk(ring, { camera, enabled: true, expected: false }, engine);
  expect(await runOk(get, group, engine)).toMatchObject({ fields: { ringNotifications: { value: true }, chime: { value: "mechanical" } } });
  expect(await runOk(get, { camera, group: "alerts" }, engine)).toMatchObject({ fields: { notifications: { value: false } } });
  expect(await rules()).toEqual(before);
  expect(property).toHaveBeenCalledTimes(1);
  expect(events).not.toHaveBeenCalled();
});

it("rechecks field permissions and external changes at dispatch", async () => {
  const { engine, dc, write, dispatch, read } = fixture();
  const off = { ...mute, confirm: true };
  const snapshot = await runOk<Doorbell>(get, group, engine);
  read.mockResolvedValueOnce({ ...snapshot, fields: { ...snapshot.fields,
    ringNotifications: { availability: "read_only", reason: "permission", value: true } } });
  expect((await runErr(ring, off, engine)).code).toBe("not_supported");
  dc.camera.online = false;
  expect((await runErr(ring, off, engine)).code).toBe("camera_offline");
  dc.camera.online = true;
  expect(write).not.toHaveBeenCalled();
  write.mockImplementationOnce(async (...args) => {
    dc.extras.doorbell!.ringNotifications = false;
    await dispatch(...args);
  });
  expect((await runErr(ring, off, engine)).detail?.setting).toEqual({ state: "conflict", actual: false });
  write.mockImplementationOnce(async (...args) => {
    dc.camera.capabilities = dc.camera.capabilities.filter(c => c !== "chime");
    await dispatch(...args);
  });
  expect((await runErr(chime, { ...silence, confirm: true }, engine)).code).toBe("not_supported");
  expect(dc.extras.doorbell!.chimeOn).toBe(true);
});

it("bounds false success readback and never repeats a timed out, unverified or signed-out write", async () => {
  const { engine, read, write, backend } = fixture();
  const off = { ...mute, confirm: true };
  vi.useFakeTimers();
  try {
    write.mockResolvedValueOnce(undefined);
    const mismatch = runErr(ring, off, engine);
    await vi.advanceTimersByTimeAsync(WRITE_SETTLE_SEC * 1000);
    expect((await mismatch).detail?.setting).toEqual({ state: "mismatch", actual: true });
    expect(read).toHaveBeenCalledTimes(3);
    backend.canRecheckSettings = async () => false;
    write.mockResolvedValueOnce(undefined);
    expect((await runErr(chime, { ...silence, confirm: true }, engine)).message).toContain("mechanical");
    expect(read).toHaveBeenCalledTimes(5);
    write.mockRejectedValueOnce(new BackendError("network_error", "Timeout"));
    expect((await runErr(ring, off, engine)).detail?.setting).toEqual({ state: "unverified", reason: "timeout" });
    write.mockImplementationOnce(async () => { read.mockRejectedValueOnce(new BackendError("rate_limited", "Paused", { retryAfterSec: 60 })); });
    expect((await runErr(ring, off, engine)).detail).toMatchObject({ setting: { state: "unverified" }, retryAfterSec: 60 });
    write.mockImplementationOnce(() => backend.logout());
    expect((await runErr(ring, off, engine)).code).toBe("not_signed_in");
    expect(write).toHaveBeenCalledTimes(5);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects stale, wrong-camera, malformed and secret-bearing snapshots before a write", async () => {
  const { backend, read, write } = fixture();
  const log: AuditEntry[] = [];
  const engine = createEngine({ backends: [backend], onExecuted: async e => { log.push(auditEntry(e)); } });
  const snapshot = await runOk<Doorbell>(get, group, engine);
  for (const extra of [{ camera: "other" }, { stale: true }, { token: "wyze://planted" },
    { fields: { ...snapshot.fields, chime: { ...snapshot.fields.chime, choices: ["off"] } } }]) {
    read.mockResolvedValueOnce({ ...snapshot, ...extra } as Doorbell);
    const err = await runErr(chime, { ...silence, confirm: true }, engine);
    expect(err.code).toBe("brand_error");
    expect(JSON.stringify(err)).not.toContain("planted");
  }
  expect(JSON.stringify(log)).not.toContain("planted");
  expect(write).not.toHaveBeenCalled();
});

it("rejects a revoked camera grant inside the queue before the doorbell setter", async () => {
  const { backend, engine, dc, write, read } = fixture();
  const send = backend.setProperty!;
  vi.spyOn(backend, "setProperty").mockImplementationOnce(async (...args) => {
    await send(...args);
    dc.camera.capabilities = dc.camera.capabilities.filter(cap => cap !== "ring_notifications");
  });
  const [paused, revoked] = await Promise.all([
    engine.execute("camera.notifications.set", { ...mute, confirm: true }),
    engine.execute(ring, { ...mute, confirm: true }),
  ]);
  expect(paused.ok).toBe(true);
  expect(revoked).toMatchObject({ ok: false, error: { code: "not_supported" } });
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("rejects stale post-write verification and discards an earlier read that arrives late", async () => {
  const { engine, read, write } = fixture();
  const old = await runOk<Doorbell>(get, group, engine);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  read.mockImplementationOnce(async () => { await delayed; return old; });
  const pending = engine.execute(get, group);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  write.mockImplementationOnce(async () => {
    read.mockResolvedValueOnce({ ...old, stale: true, fields: { ...old.fields, ringNotifications: { availability: "supported", value: false } } });
  });
  const result = await runErr(ring, { ...mute, confirm: true }, engine);
  release();
  expect(result.detail?.setting).toEqual({ state: "unverified", reason: "read_failed" });
  expect(await pending).toMatchObject({ ok: false, error: { code: "brand_error" } });
  expect(write).toHaveBeenCalledTimes(1);
});

it.each([
  ["cli", chime, silence, { chime: { value: "off" } }],
  ["mcp", ring, mute, { ringNotifications: { value: false } }],
] as const)("rechecks the %s host grant while %s waits in the camera queue", async (surface, id, edit, fields) => {
  const { backend, read, write } = fixture();
  const settings = memorySettings({ cliAccess: "changes", mcpAccess: "changes" });
  const authorize = vi.fn(accessControl(settings, surface).authorize);
  const engine = demoEngine({ backend, settings, surface, authorize });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const action = vi.spyOn(backend, "runAction").mockReturnValueOnce(gate);
  const first = engine.execute("camera.restart", { camera, confirm: true });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(action).toHaveBeenCalledOnce();

  const params = { ...edit, confirm: true };
  const queued = engine.execute(id, params);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(authorize.mock.calls.map(([cmd]) => cmd.spec.id)).toEqual(["camera.restart", id]);
  await settings.update({ cliAccess: "read", mcpAccess: "read" });
  release();
  expect(await first).toMatchObject({ ok: true });
  expect(await queued).toMatchObject({ ok: false, error: { code: "access_denied" } });
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();

  await settings.update({ cliAccess: "changes", mcpAccess: "changes" });
  expect(await runOk(id, params, engine)).toMatchObject({ camera, fields });
  expect(read.mock.calls).toEqual(Array(2).fill([camera, { fresh: true, verify: true }]));
  expect(write).toHaveBeenCalledOnce();
});
