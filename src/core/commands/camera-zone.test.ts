import { afterEach, describe, expect, it, vi } from "vitest";
import { accessControl } from "../access";
import { createDemoBackend, DEMO_IDS } from "../demo";
import { pack, unpack } from "../demo/camera-zone";
import { memorySettings } from "../engine";
import { BackendError } from "../errors";
import type { SettingsSnapshot } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import { zoneValue } from "../settings-groups/camera-zone";
import { demoEngine, runErr, runOk } from "./testkit";

type Snapshot = SettingsSnapshot<"zone">;
const camera = DEMO_IDS.nursery;
const set = "camera.detection_zone.set";
const get = "camera.settings.get";
const params = { camera, group: "zone" };
const asymmetric = Array.from({ length: 91 }, (_, i) => [0, 12, 30, 78].includes(i) ? "1" : "0").join("");

async function fixture() {
  const backend = createDemoBackend();
  const engine = demoEngine({ backend });
  const read = () => runOk<Snapshot>(get, params, engine);
  const first = await read();
  const expected = zoneValue(first)!;
  const change = { camera, enabled: true, mask: asymmetric, expected, confirm: true };
  const write = vi.spyOn(backend, "setDetectionZone");
  const reader = vi.spyOn(backend.settings!, "zone");
  return { engine, backend, read, first, change, write, reader };
}

afterEach(() => vi.useRealTimers());

describe("zone profiles", () => {
  it("packs sensor rows across byte boundaries with zero padding and either bit order", () => {
    const grid = { columns: 5, rows: 2, order: "msb" } as const;
    const cells = "1100010001";
    expect([...pack(grid, cells, false)]).toEqual([0xc4, 0x40]);
    expect([...pack({ ...grid, order: "lsb" }, cells, false)]).toEqual([0x23, 2]);
    expect(unpack(grid, new Uint8Array([0xc4, 0x40]), true)).toBe("1000100011");
    expect([...pack(grid, "1000100011", true)]).toEqual([0xc4, 0x40]);
  });

  it("rejects a pre-rotation draft even when rotating leaves every saved bit unchanged", async () => {
    const { engine, change, read, write } = await fixture();
    const saved = await runOk<Snapshot>(set, { ...change, mask: "1".repeat(91) }, engine);
    const expected = zoneValue(saved)!;
    await runOk("camera.flip.set", { camera, flipped: true }, engine);
    const rotated = zoneValue(await read())!;
    expect(rotated.mask).toBe(expected.mask);
    expect(rotated.view).not.toBe(expected.view);
    write.mockClear();
    expect((await runErr(set, { ...change, expected }, engine)).detail?.setting?.state).toBe("conflict");
    expect(write).not.toHaveBeenCalled();
  });

  it("round trips an asymmetric zone through rotation, rejects old views and resets the demo", async () => {
    const { engine, backend, read, first, change, write } = await fixture();
    expect(first).toMatchObject({ columns: 13, rows: 7, rotation: 0 });
    const saved = await runOk<Snapshot>(set, change, engine);
    expect(zoneValue(saved)?.mask).toBe(asymmetric);
    await runOk("camera.flip.set", { camera, flipped: true }, engine);
    const rotated = await read();
    expect(rotated.rotation).toBe(180);
    expect(zoneValue(rotated)?.mask).toBe([...asymmetric].reverse().join(""));
    expect((await runErr(set, { ...change, expected: zoneValue(saved) }, engine)).detail?.setting?.state).toBe("conflict");
    await runOk(set, { ...change, expected: zoneValue(rotated) }, engine);
    await runOk("camera.ptz.move", { camera, direction: "right" }, engine);
    expect((await runErr(set, { ...change, expected: { ...zoneValue(rotated), mask: asymmetric } }, engine)).detail?.setting?.state).toBe("conflict");
    expect(write).toHaveBeenCalledTimes(2);
    backend.setScenario("default");
    expect(zoneValue(await read())).toEqual(zoneValue(first));
  });
});

describe(set, () => {
  it("rejects malformed, empty, wrong-sized and unsupported edits before dispatch", async () => {
    const { engine, change, write, backend, reader } = await fixture();
    for (const edit of [{ mask: "x" }, { mask: "0".repeat(91) }, { enabled: false }, { expected: undefined },
      { mask: "1", expected: { ...change.expected, mask: "1" } }, { enabled: "true" }]) {
      expect((await runErr(set, { ...change, ...edit }, engine)).code).toBe("bad_params");
    }
    expect((await runErr(set, { ...change, camera: DEMO_IDS.shed }, engine)).code).toBe("not_supported");
    expect((await runErr(get, { ...params, camera: DEMO_IDS.shed }, engine)).code).toBe("not_supported");
    expect((await runErr(set, { ...change, camera: DEMO_IDS.garage }, engine)).code).toBe("camera_offline");
    const cam = backend.world.camera(camera).camera;
    cam.capabilities = cam.capabilities.filter(c => c !== "detection_zone");
    reader.mockClear();
    expect((await runErr(set, change, engine)).code).toBe("not_supported");
    expect(reader).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("checks any lost square, including equal-size edits, and retains the mask across off and on", async () => {
    const { engine, change, write } = await fixture();
    const original = change.expected.mask;
    const shifted = original.slice(1) + original[0];
    expect((await runErr(set, { ...change, mask: shifted, confirm: false }, engine)).code).toBe("needs_confirm");
    expect(write).not.toHaveBeenCalled();
    const off = await runOk<Snapshot>(set, { ...change, enabled: false, mask: original, confirm: false }, engine);
    expect(zoneValue(off)).toMatchObject({ enabled: false, mask: original });
    const enable = { ...change, expected: zoneValue(off), mask: original, confirm: false };
    expect((await runErr(set, enable, engine)).code).toBe("needs_confirm");
    const on = await runOk<Snapshot>(set, { ...enable, confirm: true }, engine);
    expect(zoneValue(on)).toEqual(change.expected);
    await runOk(set, { ...change, mask: "1".repeat(91), confirm: false }, engine);
    expect(write).toHaveBeenCalledTimes(3);
  });

  it("guards against a forged baseline and serializes concurrent editors", async () => {
    const { engine, change, write } = await fixture();
    const forged = { ...change, expected: { ...change.expected, mask: asymmetric }, confirm: false };
    expect((await runErr(set, forged, engine)).detail?.setting?.state).toBe("conflict");
    const results = await Promise.all([engine.execute(set, change), engine.execute(set, change)]);
    expect(results.map(r => r.ok ? "saved" : r.error.detail?.setting?.state)).toEqual(["saved", "conflict"]);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("rejects wrong-camera, stale and malformed reads without exposing the payload", async () => {
    const { engine, change, first, reader, write } = await fixture();
    for (const extra of [{ camera: DEMO_IDS.driveway }, { stale: true }, { columns: 12 }, { secret: "wyze://planted" }]) {
      reader.mockResolvedValueOnce({ ...first, ...extra });
      const error = await runErr(set, change, engine);
      expect(error.code).toBe("brand_error");
      expect(JSON.stringify(error)).not.toContain("planted");
    }
    expect(write).not.toHaveBeenCalled();
  });

  it("rechecks a stale acknowledgement once, never resends, and leaves confirmed state intact", async () => {
    const { engine, change, read, write, reader } = await fixture();
    vi.useFakeTimers();
    write.mockResolvedValueOnce(undefined);
    const pending = runErr(set, change, engine);
    await vi.advanceTimersByTimeAsync(WRITE_SETTLE_SEC * 1000);
    expect((await pending).detail?.setting?.state).toBe("mismatch");
    expect(reader).toHaveBeenCalledTimes(3);
    expect(reader).toHaveBeenLastCalledWith(camera, { fresh: true, verify: true });
    expect(write).toHaveBeenCalledTimes(1);
    expect(zoneValue(await read())).toEqual(change.expected);
  });

  it("handles partial application, timeout and rate-limited readback without replay", async () => {
    const { engine, first, change, write, reader } = await fixture();
    for (const reason of ["timeout", "partial"] as const) {
      write.mockRejectedValueOnce(new BackendError("network_error", "wyze://planted", { setting: { state: "unverified", reason } }));
      const err = await runErr(set, change, engine);
      expect(err.detail?.setting).toEqual({ state: "unverified", reason });
      expect(JSON.stringify(err)).not.toContain("planted");
    }
    reader.mockResolvedValueOnce(first).mockRejectedValueOnce(new BackendError("rate_limited", "Wait.", { retryAfterSec: 40 }));
    expect(await runErr(set, change, engine)).toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 40 } });
    expect(write).toHaveBeenCalledTimes(3);
    expect(reader).toHaveBeenCalledTimes(4);
  });

  it("discards a late read after saving and a delayed verification after logout", async () => {
    const { engine, first, change, reader, write } = await fixture();
    let finishRead!: (snapshot: Snapshot) => void;
    const old = new Promise<Snapshot>(resolve => { finishRead = resolve; });
    reader.mockImplementationOnce(() => old);
    const query = engine.execute(get, params);
    await vi.waitFor(() => expect(reader).toHaveBeenCalledOnce());
    const saved = await runOk<Snapshot>(set, change, engine);
    finishRead(first);
    expect(await query).toMatchObject({ ok: false, error: { code: "brand_error" } });

    reader.mockClear();
    let finishVerify!: (snapshot: Snapshot) => void;
    const verify = new Promise<Snapshot>(resolve => { finishVerify = resolve; });
    reader.mockResolvedValueOnce(saved).mockImplementationOnce(() => verify);
    const pending = engine.execute(set, { ...change, expected: zoneValue(saved), enabled: false });
    await vi.waitFor(() => expect(reader).toHaveBeenCalledTimes(2));
    await runOk("auth.logout", { brand: "demo" }, engine);
    finishVerify(saved);
    expect(await pending).toMatchObject({ ok: false, error: { code: "not_signed_in" } });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it.each(["cli", "mcp"] as const)("denies a read-only %s grant before even reading the baseline", async surface => {
    const { backend, change, reader, write } = await fixture();
    const settings = memorySettings({ cliAccess: "read", mcpAccess: "read" });
    const engine = demoEngine({ surface, backend, settings, authorize: accessControl(settings, surface).authorize });
    expect((await runErr(set, change, engine)).code).toBe("access_denied");
    expect(reader).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});
