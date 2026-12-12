import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCESS_SETTING, accessControl } from "../access";
import { createDemoBackend, createDemoStreams, DEMO_IDS } from "../demo";
import { memorySettings } from "../engine";
import { BackendError } from "../errors";
import type { SettingsSnapshot } from "../model";
import { allCommands } from "../registry";
import { demoEngine, runErr, runOk } from "./testkit";

const camera = DEMO_IDS.driveway;
const get = "camera.settings.get";
const set = "camera.notifications.set";
const params = { camera, group: "alerts" };
const off = { camera, enabled: false, expected: true, confirm: true };

function snapshot(value: boolean): SettingsSnapshot<"alerts"> {
  return { camera, group: "alerts", readAt: new Date().toISOString(), stale: false, fields: { notifications: { availability: "supported", value } } };
}

function fixture() {
  const backend = createDemoBackend();
  const read = vi.fn(async () => snapshot(backend.world.camera(camera).camera.settings.notifications === true));
  backend.settings = { alerts: read };
  const write = vi.spyOn(backend, "setProperty");
  return { backend, read, write, engine: demoEngine({ backend }) };
}

afterEach(() => vi.useRealTimers());

describe("camera.settings.get", () => {
  it("validates the camera and group, forwards both refresh conventions and never polls", async () => {
    const { engine, read } = fixture();
    const command = engine.commands().find((c) => c.id === get);
    expect(command).toMatchObject({ effect: "query", poll: null, surfaces: ["ui", "cli", "mcp"] });
    expect(command?.params).toMatchObject({ properties: { group: { enum: expect.arrayContaining(["alerts", "detection"]) } } });
    for (const p of [{ camera }, { ...params, camera: "missing" }, { ...params, group: "raw" }, { ...params, fresh: "yes" }]) {
      expect((await runErr(get, p, engine)).code).toBe("bad_params");
    }
    expect((await runErr(get, { camera, group: "lights" }, engine)).code).toBe("not_supported");
    expect(read).not.toHaveBeenCalled();
    await runOk(get, { ...params, camera: "Driveway" }, engine);
    expect(read).toHaveBeenLastCalledWith(camera, { fresh: false });
    await runOk(get, { ...params, fresh: true }, engine);
    expect(read).toHaveBeenLastCalledWith(camera, { fresh: true });
    await engine.execute(get, params, { fresh: true });
    expect(read).toHaveBeenLastCalledWith(camera, { fresh: true });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("rejects hidden groups, wrong identities and raw data without leaking the answer", async () => {
    const { engine, read } = fixture();
    read.mockResolvedValueOnce({ ...snapshot(true), fields: { notifications: { availability: "unentitled" } } });
    expect((await runErr(get, params, engine)).code).toBe("not_supported");
    for (const extra of [{ camera: "other" }, { group: "detection" }, { token: "wyze://planted" }]) {
      read.mockResolvedValueOnce({ ...snapshot(true), ...extra } as SettingsSnapshot<"alerts">);
      const err = await runErr(get, params, engine);
      expect(err.code).toBe("brand_error");
      expect(JSON.stringify(err)).not.toContain("planted");
    }
  });

  it("keeps playback and Talk available during a slow read and after a write", async () => {
    const { backend, read } = fixture();
    const streams = createDemoStreams(backend);
    const connect = vi.fn(async () => "answer");
    const engine = demoEngine({ backend, streams: { ...streams, connect } });
    await runOk("camera.list", {}, engine);
    const talk = { camera, viewer: "9eb9c100-90d5-4ede-ac77-02f3086137a1" };
    await runOk("stream.talk.start", talk, engine);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    read.mockImplementationOnce(async () => { await gate; return snapshot(true); });
    const pending = engine.execute(get, params);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    await runOk("stream.talk.stop", talk, engine);
    await runOk(set, off, engine);
    release();
    expect((await pending).ok).toBe(false);
    backend.cameras = async () => { throw new Error("Cloud busy"); };
    expect(await runOk("stream.status", { camera }, engine)).toMatchObject([{ camera, state: "live" }]);
    expect(connect).not.toHaveBeenCalled();
  });

  it("checks access before reading", async () => {
    const { backend, read } = fixture();
    const engine = demoEngine({ backend, surface: "mcp", authorize: async () => "Off" });
    expect((await runErr(get, params, engine)).code).toBe("access_denied");
    expect(read).not.toHaveBeenCalled();
  });
});

describe("verified settings", () => {
  it("serializes two editors, checks expected false and leaves confirmation intact", async () => {
    const { engine, write } = fixture();
    expect((await runErr(set, { ...off, confirm: false }, engine)).code).toBe("needs_confirm");
    expect((await runErr(set, { ...off, expected: 1 }, engine)).code).toBe("bad_params");
    const [first, second] = await Promise.all([engine.execute(set, off), engine.execute(set, off)]);
    expect(first).toMatchObject({ ok: true, result: { value: false } });
    expect(second).toMatchObject({ ok: false, error: { detail: { setting: { state: "conflict", actual: false } } } });
    expect(write).toHaveBeenCalledTimes(1);
    await runOk(set, { camera, expected: false, enabled: true }, engine);
    expect((await runErr(set, { ...off, expected: false }, engine)).detail?.setting).toEqual({ state: "conflict", actual: true });
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("rechecks a capability that disappeared while the edit was queued", async () => {
    const { engine, backend, write } = fixture();
    await runOk(get, params, engine);
    const target = backend.world.camera(camera).camera;
    target.capabilities = target.capabilities.filter((c) => c !== "notifications");
    expect((await runErr(set, off, engine)).code).toBe("not_supported");
    expect(write).not.toHaveBeenCalled();
  });

  it("rejects stale or read-only drafts before dispatch", async () => {
    const { engine, read, write } = fixture();
    read.mockResolvedValueOnce({ ...snapshot(true), stale: true });
    expect((await runErr(set, off, engine)).code).toBe("brand_error");
    read.mockResolvedValueOnce({ ...snapshot(true), fields: { notifications: { availability: "read_only", reason: "permission", value: true } } });
    expect((await runErr(set, off, engine)).code).toBe("not_supported");
    expect(write).not.toHaveBeenCalled();
  });

  it.each([true, false])("allows one delayed recheck, eventually applied %s", async (unchanged) => {
    vi.useFakeTimers();
    const { engine, read, write } = fixture();
    read.mockResolvedValueOnce(snapshot(true)).mockResolvedValueOnce(snapshot(true)).mockResolvedValueOnce(snapshot(unchanged));
    const save = engine.execute(set, off);
    await vi.advanceTimersByTimeAsync(1999);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await save).toMatchObject(unchanged ? { ok: false, error: { detail: { setting: { state: "mismatch", actual: true } } } }
      : { ok: true, result: { value: false } });
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("does not use a failed or stale readback as confirmation", async () => {
    const { engine, read, write } = fixture();
    read.mockResolvedValueOnce(snapshot(true)).mockResolvedValueOnce({ ...snapshot(false), stale: true });
    expect((await runErr(set, off, engine)).detail?.setting).toEqual({ state: "unverified", reason: "read_failed" });
    write.mockRejectedValueOnce(new BackendError("network_error", "Timeout"));
    expect(await runErr(set, { camera, enabled: true }, engine)).toMatchObject({ code: "network_error", detail: { setting: { state: "unverified", reason: "timeout" } } });
    expect(write).toHaveBeenCalledTimes(2);
  });
});

it.each(["cli", "mcp"] as const)("checks every settings command against the current %s grant before validation or I/O", async surface => {
  const backend = createDemoBackend();
  const list = vi.spyOn(backend, "cameras");
  const settings = memorySettings();
  const { authorize } = accessControl(settings, surface);
  const engine = demoEngine({ backend, settings, surface, authorize });
  const commands = allCommands().filter(spec => spec.cameraSettings);
  expect(commands.map(c => c.id)).toEqual(expect.arrayContaining([get, set, "camera.sd.format", "camera.ptz_scan.set"]));
  for (const level of ["off", "read", "changes", "full"] as const) {
    await settings.update({ [ACCESS_SETTING[surface]]: level });
    for (const command of commands) {
      const allowed = level === "full" || (level === "changes" && command.id !== "camera.sd.format")
        || (level === "read" && [get, "camera.sd.get"].includes(command.id));
      const err = await runErr(command.id, {}, engine);
      expect(err.code, command.id + " / " + level).toBe(allowed ? "bad_params" : "access_denied");
    }
  }
  expect(list).not.toHaveBeenCalled();
});
