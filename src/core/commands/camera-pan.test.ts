import { afterEach, expect, it, vi } from "vitest";
import { accessControl } from "../access";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { memorySettings } from "../engine";
import { BackendError } from "../errors";
import type { SettingsSnapshot } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import type { PanSnapshot } from "../settings-groups/camera-pan";
import { zoneValue } from "../settings-groups/camera-zone";
import { demoEngine, runErr, runOk } from "./testkit";

const camera = DEMO_IDS.nursery;
const request = { camera, group: "pan" };
const get = "camera.settings.get";
const scan = "camera.ptz_scan.set";
const reset = "camera.ptz.reset";
const tracking = "camera.ptz_tracking.set";
const speed = "camera.ptz_speed.set";
const home = "camera.ptz_home_position.set";
const setZone = "camera.detection_zone.set";
const edits = [
  [tracking, { enabled: true }],
  [speed, { speed: 7 }],
  [home, { position: "Door" }],
  [scan, { enabled: true, confirm: true }],
  [reset, { confirm: true }],
] as const;

async function fixture(shared = false) {
  const backend = createDemoBackend({ readOnlyCamera: shared ? camera : undefined });
  const engine = demoEngine({ backend });
  const read = () => runOk<PanSnapshot>(get, request, engine);
  const zone = () => runOk<SettingsSnapshot<"zone">>(get, { camera, group: "zone" }, engine);
  const first = await read();
  const args = { camera, expected: first.revision };
  const writer = vi.spyOn(backend, "setPan");
  const reader = vi.spyOn(backend.settings!, "pan");
  return { backend, engine, first, args, writer, reader, read, zone };
}

afterEach(() => vi.useRealTimers());

it("offers the invented profile, updates only requested fields and resets the demo", async () => {
  const { engine, backend, first, args, read } = await fixture();
  expect((await runErr(get, { ...request, camera: DEMO_IDS.driveway }, engine)).code).toBe("not_supported");
  expect(first.fields).toMatchObject({
    speed: { value: 5, min: 1, max: 9, step: 1 }, tracking: { value: false },
    waypoints: { availability: "read_only", value: ["Crib", "Door", "Window"] },
  });
  const tracked = await runOk<PanSnapshot>(tracking, { ...args, enabled: true }, engine);
  expect(tracked.fields.tracking).toMatchObject({ value: true });
  const faster = await runOk<PanSnapshot>(speed, { camera, expected: tracked.revision, speed: 9 }, engine);
  expect(faster.fields).toMatchObject({ speed: { value: 9 }, tracking: { value: true }, home: { value: "Center" } });
  backend.setScenario("default");
  expect((await read()).fields).toEqual(first.fields);
});

it.each(edits)("%s denies missing revisions, unsupported cameras, read-only profiles and insufficient grants", async (id, params) => {
  const { first, engine, args, backend, writer } = await fixture(true);
  expect(first).toMatchObject({ reset: false, fields: { tracking: { availability: "read_only" } } });
  expect((await runErr(id, { camera, ...params }, engine)).code).toBe("bad_params");
  expect((await runErr(id, { ...args, ...params, camera: DEMO_IDS.driveway }, engine)).code).toBe("not_supported");
  expect((await runErr(id, { ...args, ...params }, engine)).code).toBe("not_supported");
  const settings = memorySettings({ cliAccess: "read", mcpAccess: "read" });
  for (const surface of ["cli", "mcp"] as const) {
    const limited = demoEngine({ surface, backend, settings, authorize: accessControl(settings, surface).authorize });
    expect((await runErr(id, { ...args, ...params }, limited)).code).toBe("access_denied");
  }
  expect(writer).not.toHaveBeenCalled();
});

it("validates bounds, choices, hidden operations and permissions again at dispatch", async () => {
  const { engine, backend, args, writer } = await fixture();
  for (const value of [0, 10, 1.5]) expect((await runErr(speed, { ...args, speed: value }, engine)).code).toBe("bad_params");
  expect((await runErr(home, { ...args, position: "Garden" }, engine)).code).toBe("bad_params");
  expect((await runErr(tracking, { ...args, enabled: "yes" }, engine)).code).toBe("bad_params");
  expect((await runErr(scan, { ...args, enabled: 1 }, engine)).code).toBe("bad_params");
  const cam = backend.world.camera(camera).camera;
  cam.capabilities = cam.capabilities.filter(c => c !== "ptz_tracking");
  expect((await runErr(tracking, { ...args, enabled: true }, engine)).code).toBe("not_supported");
  expect(writer).not.toHaveBeenCalled();
  await expect(backend.setPan!(camera, args.expected, { key: "tracking", value: true }, () => {})).rejects.toMatchObject({ code: "not_supported" });
  cam.capabilities = cam.capabilities.filter(c => c !== "detection_zone");
  expect((await runErr(scan, { ...args, enabled: true, confirm: true }, engine)).code).toBe("not_supported");
  cam.on = false;
  expect((await runErr(speed, { ...args, speed: 6 }, engine)).code).toBe("camera_offline");
});

it("distinguishes choosing Home, going Home and a confirmed reset to center", async () => {
  const { engine, backend, args, writer, read } = await fixture();
  const pose = () => backend.extras(camera).ptz;
  await runOk(home, { ...args, position: "Door" }, engine);
  expect(pose()).toEqual({ pan: 0, tilt: 0 });
  await runOk("camera.ptz.home", { camera }, engine);
  expect(pose()).toEqual({ pan: 120, tilt: 0 });
  const expected = (await read()).revision;
  expect((await runErr(reset, { camera, expected }, engine)).code).toBe("needs_confirm");
  expect(writer).toHaveBeenCalledOnce();
  expect(await runOk(reset, { camera, expected, confirm: true }, engine)).toMatchObject({ message: "Position reset requested." });
  expect(pose()).toEqual({ pan: 0, tilt: 0 });
  expect((await read()).fields.home).toMatchObject({ value: "Door" });
});

it("locks out current and old zone drafts while scanning and retains the mask until explicit reactivation", async () => {
  const { engine, backend, args, writer, zone } = await fixture();
  const before = zoneValue(await zone())!;
  const start = { ...args, enabled: true };
  expect(await runErr(scan, start, engine)).toMatchObject({ code: "needs_confirm", message: expect.stringMatching(/miss motion.*detection zone.*back on/) });
  expect(writer).not.toHaveBeenCalled();
  expect(zoneValue(await zone())).toEqual(before);
  const active = await runOk<PanSnapshot>(scan, { ...start, confirm: true }, engine);
  const locked = await zone();
  expect(locked).toMatchObject({ scanning: true, fields: { enabled: { availability: "read_only", value: false }, mask: { availability: "read_only", value: before.mask } } });
  const save = vi.spyOn(backend, "setDetectionZone");
  const edit = { enabled: true, mask: before.mask, expected: { ...before, view: locked.view, enabled: false } };
  for (const expected of [before, edit.expected]) {
    expect((await runErr(setZone, { ...edit, camera, expected, confirm: true }, engine)).code).toBe("not_supported");
  }
  expect(save).not.toHaveBeenCalled();
  await expect(backend.setDetectionZone!(camera, edit)).rejects.toMatchObject({ code: "not_supported" });
  const stop = { camera, expected: active.revision, enabled: false };
  expect((await runErr(scan, stop, engine)).code).toBe("needs_confirm");
  await runOk(scan, { ...stop, confirm: true }, engine);
  const off = zoneValue(await zone())!;
  expect(off).toMatchObject({ enabled: false, mask: before.mask });
  expect((await runErr(setZone, { camera, ...edit, confirm: true }, engine)).detail?.setting?.state).toBe("conflict");
  const resume = { ...edit, camera, expected: off };
  expect((await runErr(setZone, resume, engine)).code).toBe("needs_confirm");
  await runOk(setZone, { ...resume, confirm: true }, engine);
  expect(zoneValue(await zone())).toMatchObject({ enabled: true, mask: before.mask });
  expect((await runErr(setZone, { camera, ...edit, expected: before, confirm: true }, engine)).detail?.setting?.state).toBe("conflict");
  expect(writer).toHaveBeenCalledTimes(2);
});

it("rejects scans confirmed against an old zone or pose and serializes conflicting settings edits", async () => {
  const { engine, args, zone, writer, read } = await fixture();
  const expected = zoneValue(await zone())!;
  await runOk(setZone, { camera, expected, mask: "1".repeat(expected.mask.length), enabled: true }, engine);
  const start = { ...args, enabled: true, confirm: true };
  expect((await runErr(scan, start, engine)).message).toContain("Reload");
  const current = await read();
  await runOk("camera.ptz.move", { camera, direction: "left" }, engine);
  expect((await runErr(scan, { ...start, expected: current.revision }, engine)).message).toContain("Reload");
  expect(writer).not.toHaveBeenCalled();
  const edit = { ...start, expected: (await read()).revision };
  const results = await Promise.all([engine.execute(scan, edit), engine.execute(scan, edit)]);
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(writer).toHaveBeenCalledOnce();
});

it("requires fresh, correctly scoped verification including the coupled zone, with at most one recheck", async () => {
  const { engine, first, args, writer, reader } = await fixture();
  for (const extra of [{ camera: DEMO_IDS.driveway }, { stale: true }, { token: "wyze://planted" }]) {
    reader.mockResolvedValueOnce({ ...first, ...extra });
    expect((await runErr(speed, { ...args, speed: 2 }, engine)).code).toBe("brand_error");
  }
  expect(writer).not.toHaveBeenCalled();
  reader.mockClear();
  vi.useFakeTimers();
  const partial = { ...first, fields: { ...first.fields, scan: { availability: "supported", value: true } } } as const;
  reader.mockResolvedValueOnce(first).mockResolvedValueOnce(partial)
    .mockResolvedValueOnce({ ...partial, zoneEnabled: false, maskRevision: "f".repeat(64) });
  const pending = runErr(scan, { ...args, enabled: true, confirm: true }, engine);
  await vi.advanceTimersByTimeAsync(WRITE_SETTLE_SEC * 1000);
  expect((await pending).detail?.setting).toEqual({ state: "unverified", reason: "partial" });
  expect(writer).toHaveBeenCalledOnce();
  expect(reader).toHaveBeenCalledTimes(3);
  expect(reader).toHaveBeenLastCalledWith(camera, { fresh: true, verify: true });
});

it("does not replay a timeout or a rate-limited verification and discards late verification after logout", async () => {
  const { engine, first, args, reader, writer, read } = await fixture();
  writer.mockRejectedValueOnce(new BackendError("network_error", "wyze://planted"));
  const failure = await runErr(speed, { ...args, speed: 2 }, engine);
  expect(failure.detail?.setting).toEqual({ state: "unverified", reason: "timeout" });
  expect(JSON.stringify(failure)).not.toContain("planted");
  reader.mockResolvedValueOnce(first).mockRejectedValueOnce(new BackendError("rate_limited", "Wait.", { retryAfterSec: 60 }));
  expect(await runErr(speed, { ...args, speed: 2 }, engine)).toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 60 } });
  expect(reader).toHaveBeenCalledTimes(3);
  const fresh = await read();
  reader.mockClear();
  let finish!: (snapshot: PanSnapshot) => void;
  reader.mockResolvedValueOnce(fresh).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = engine.execute(speed, { camera, expected: fresh.revision, speed: 3 });
  await vi.waitFor(() => expect(reader).toHaveBeenCalledTimes(2));
  await runOk("auth.logout", { brand: "demo" }, engine);
  finish(first);
  expect(await pending).toMatchObject({ ok: false, error: { code: "not_signed_in" } });
  expect(writer).toHaveBeenCalledTimes(3);
});

it("expires a draft even when a full scan cycle leaves the old disabled zone and pose identical", async () => {
  const { engine, zone, read } = await fixture();
  const enabled = zoneValue(await zone())!;
  await runOk(setZone, { camera, enabled: false, mask: enabled.mask, expected: enabled }, engine);
  const expected = zoneValue(await zone())!;
  for (const scanning of [true, false]) {
    await runOk(scan, { camera, enabled: scanning, expected: (await read()).revision, confirm: true }, engine);
  }
  const after = zoneValue(await zone())!;
  expect(after).toMatchObject({ enabled: false, mask: expected.mask });
  expect(after.view).not.toBe(expected.view);
  const stale = { camera, enabled: true, mask: expected.mask, expected, confirm: true };
  expect((await runErr(setZone, stale, engine)).detail?.setting?.state).toBe("conflict");
});

it("keeps the sensor mask through rotation during a scan and rejects drafts from the old orientation", async () => {
  const { engine, args, zone, read, writer, backend } = await fixture();
  const original = zoneValue(await zone())!;
  const active = await runOk<PanSnapshot>(scan, { ...args, enabled: true, confirm: true }, engine);
  await runOk("camera.flip.set", { camera, flipped: true, expected: false }, engine);
  const rotated = await zone();
  const mask = [...original.mask].reverse().join("");
  expect(rotated).toMatchObject({ rotation: 180, scanning: true, fields: { mask: { value: mask }, enabled: { value: false } } });
  const stop = { camera, expected: active.revision, enabled: false, confirm: true };
  expect((await runErr(scan, stop, engine)).message).toContain("Reload");
  expect(writer).toHaveBeenCalledOnce();
  const latest = await read();
  expect(latest.maskRevision).toBe(active.maskRevision);
  await runOk(scan, { ...stop, expected: latest.revision }, engine);
  const off = zoneValue(await zone())!;
  expect(off).toMatchObject({ enabled: false, mask });
  const writeZone = vi.spyOn(backend, "setDetectionZone");
  const stale = { camera, expected: original, enabled: true, mask: original.mask, confirm: true };
  expect((await runErr(setZone, stale, engine)).detail?.setting?.state).toBe("conflict");
  expect(writeZone).not.toHaveBeenCalled();
  await runOk(setZone, { ...stale, expected: off, mask }, engine);
  expect(zoneValue(await zone())).toMatchObject({ enabled: true, mask });
});
