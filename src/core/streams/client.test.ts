import { afterEach, describe, expect, it, vi } from "vitest";

import { crash, FAKE_CAMERAS as CAMERAS, fakeOptions, seen } from "../../../test/fake-streamd/server";
import { BackendError } from "../errors";
import { createStreamClient, ptzBody, settingBody, type StreamClient } from "./client";
import { parseStatus } from "./protocol";

const OFFER = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\n";

const open: StreamClient[] = [];
const make = (mode = "normal"): StreamClient => {
  const c = createStreamClient(fakeOptions(mode));
  open.push(c);
  return c;
};

afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.close()));
});

const errorOf = async (p: Promise<unknown>): Promise<BackendError> => {
  const err = await p.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(BackendError);
  return err as BackendError;
};

/** No error a surface could see carries the token or a source URL. */
const expectSafe = (err: BackendError, token: string) => {
  const text = JSON.stringify({ message: err.message, detail: err.detail, stack: err.stack });
  expect(text).not.toContain(token);
  for (const c of CAMERAS) expect(text).not.toContain(c.source);
  expect(text).not.toContain("s3cr3t");
};

describe("createStreamClient", () => {
  it("starts the server on first use and maps GET /status", async () => {
    const client = make();
    await client.setCameras(CAMERAS);
    const all = await client.status();
    expect(all.map((s) => s.camera)).toEqual(["cam-1", "cam-2"]);
    expect(all[0]).toMatchObject({ state: "live", path: "tutk", route: "lan", codec: "h264", width: 1920, height: 1080, lastError: null });
    expect(all[0]).toMatchObject({ fps: 20, kbps: 1200, viewers: 0 });
    expect(await client.status("cam-2")).toHaveLength(1);
    expect(await client.status("cam-9")).toEqual([]);
  });

  it("sends the token on every call", async () => {
    const client = make();
    await client.setCameras(CAMERAS);
    const ep = await client.process.ready();
    const calls = async () => (await seen(ep)).requests.filter((r) => !r.path.startsWith("/__fake"));
    // The readiness probe: one GET /status or more (a slow server can 401 or time out the first),
    // ending in an authorized one. Counted here, not assumed, so a retried probe is no extra call.
    const probes = await calls();
    expect(probes.length).toBeGreaterThanOrEqual(1);
    expect(new Set(probes.map((r) => `${r.method} ${r.path}`))).toEqual(new Set(["GET /status"]));
    expect(probes.at(-1)?.authorized).toBe(true);

    await client.status();
    expect(await client.connect("cam-1", OFFER)).toMatch(/^v=0/);
    await client.restart("cam-1");
    await client.setQuality("cam-1", "sd");
    expect((await client.status("cam-1"))[0]).toMatchObject({ width: 640, height: 360 });

    const requests = (await calls()).slice(probes.length);
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /status",
      "POST /cameras/cam-1/webrtc",
      "POST /cameras/cam-1/restart",
      "POST /cameras/cam-1/quality",
      "GET /status",
    ]);
    expect(requests.every((r) => r.authorized)).toBe(true);
  });

  it("sends pan and tilt as POST /cameras/{id}/ptz and maps 501 to not_supported", async () => {
    const client = make();
    await client.setCameras(CAMERAS);
    const err = await errorOf(client.ptz("cam-1", { kind: "ptz_move", direction: "left", steps: 2 }));
    expect(err.code).toBe("not_supported");
    expectSafe(err, (await client.process.ready()).token);
    const ep = await client.process.ready();
    const requests = (await seen(ep)).requests.filter((r) => r.path.endsWith("/ptz"));
    expect(requests).toEqual([{ method: "POST", path: "/cameras/cam-1/ptz", authorized: true }]);
  });

  it("builds each ptz body as streamd takes it", () => {
    expect(JSON.parse(ptzBody({ kind: "ptz_move", direction: "up", steps: 3 }))).toEqual({ direction: "up", steps: 3 });
    expect(JSON.parse(ptzBody({ kind: "ptz_goto", pan: -90, tilt: 10 }))).toEqual({ pan: -90, tilt: 10 });
    expect(JSON.parse(ptzBody({ kind: "ptz_home" }))).toEqual({ home: true });
  });

  it("sends a setting as POST /cameras/{id}/settings: 204 for one the source lists, 501 not_supported for one it does not", async () => {
    const client = make();
    await client.setCameras([{ ...CAMERAS[0]!, source: `${CAMERAS[0]!.source}&settings=night_vision,logo` }, CAMERAS[1]!]);
    await client.setting("cam-1", { name: "night_vision", value: "off" });
    await client.setting("cam-1", { name: "logo", value: true });
    const err = await errorOf(client.setting("cam-2", { name: "flip", value: true }));
    expect(err.code).toBe("not_supported");
    expect(err.detail).toMatchObject({ status: 501 });
    const ep = await client.process.ready();
    expectSafe(err, ep.token);
    const s = await seen(ep);
    expect(s.requests.filter((r) => r.path.endsWith("/settings"))).toEqual([
      { method: "POST", path: "/cameras/cam-1/settings", authorized: true },
      { method: "POST", path: "/cameras/cam-1/settings", authorized: true },
      { method: "POST", path: "/cameras/cam-2/settings", authorized: true },
    ]);
    expect(s.settings).toEqual([
      { camera: "cam-1", name: "night_vision", value: "off" },
      { camera: "cam-1", name: "logo", value: true },
    ]);
  });

  it("maps a setting's 400 to stream_error with the camera's path", async () => {
    const client = make();
    await client.setCameras(CAMERAS);
    // The fake answers 400 for a body it cannot read; a bad value never leaves the typed client, so force one.
    const err = await errorOf(client.setting("cam-1", { name: "night_vision", value: "dim" } as never));
    expect(err.code).toBe("stream_error");
    expect(err.detail).toMatchObject({ status: 400, path: "tutk" });
  });

  it("builds each setting body as streamd takes it", () => {
    expect(JSON.parse(settingBody({ name: "night_vision", value: "auto" }))).toEqual({ name: "night_vision", value: "auto" });
    expect(JSON.parse(settingBody({ name: "status_light", value: false }))).toEqual({ name: "status_light", value: false });
    expect(JSON.parse(settingBody({ name: "flip", value: true }))).toEqual({ name: "flip", value: true });
    expect(JSON.parse(settingBody({ name: "logo", value: true }))).toEqual({ name: "logo", value: true });
  });

  it("resends the camera list when cameras change", async () => {
    const client = make();
    await client.setCameras(CAMERAS);
    expect(await client.status()).toHaveLength(2);
    await client.setCameras(CAMERAS.slice(0, 1));
    await vi.waitFor(async () => expect((await client.status()).map((s) => s.camera)).toEqual(["cam-1"]));
  });

  it("waits for the process's setCameras (streamd's applied echo) before it resolves", async () => {
    const client = make();
    let echo!: () => void;
    const spy = vi.spyOn(client.process, "setCameras").mockImplementation(() => new Promise<void>((resolve) => (echo = resolve)));
    let done = false;
    const call = client.setCameras(CAMERAS).then(() => void (done = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(spy).toHaveBeenCalledWith(CAMERAS);
    expect(done).toBe(false);
    echo();
    await call;
    expect(done).toBe(true);
  });

  it("maps failures to stream_error with detail.path and status, never leaking secrets", async () => {
    const client = make();
    await client.setCameras(CAMERAS);
    const { token } = await client.process.ready();

    const bad = await errorOf(client.connect("cam-1", "not an offer"));
    expect(bad.code).toBe("stream_error");
    expect(bad.detail).toEqual({ path: "tutk", status: 400 });
    expectSafe(bad, token);

    const unknown = await errorOf(client.restart("cam-9"));
    expect(unknown.code).toBe("stream_error");
    expect(unknown.detail).toEqual({ status: 404 });
    expectSafe(unknown, token);
  });

  it("is usable right after start even when the server applies stdin late", async () => {
    const client = make("slow-hello");
    await client.setCameras(CAMERAS);
    // Without waiting for the token this first call would get a 401 (stream_error).
    await expect(client.status()).resolves.toBeInstanceOf(Array);
  });

  it("never passes a source URL through lastError", async () => {
    const client = make("leaky");
    await client.setCameras(CAMERAS);
    const all = await client.status();
    // connect_failed is not a code the contract knows, so it reads as stream_error.
    expect(all[0]?.lastError).toMatchObject({ code: "stream_error", message: "The stream failed." });
    expect(JSON.stringify(all)).not.toContain("s3cr3t");
  });

  it("keeps working after the server crashes and restarts", async () => {
    const client = make();
    await client.setCameras(CAMERAS);
    const first = await client.process.ready();
    await crash(first);
    await vi.waitFor(() => expect(client.process.status).not.toBe("running"));
    expect(await client.status()).toHaveLength(2);
    expect((await client.process.ready()).token).not.toBe(first.token);
  });

  it("answers stream_error once the server has given up", async () => {
    const client = make("crash");
    await client.setCameras(CAMERAS);
    const { token } = await client.process.ready();
    await vi.waitFor(() => expect(client.process.status).toBe("failed"), { timeout: 10_000, interval: 50 });
    const err = await errorOf(client.connect("cam-1", OFFER));
    expect(err.code).toBe("stream_error");
    expect(err.message).toMatch(/repeated crashes/);
    expect(err.detail).toEqual({ path: "tutk" });
    expectSafe(err, token);
    const logs = client.process.logs().join("\n");
    expect(logs).not.toContain(token);
    for (const c of CAMERAS) expect(logs).not.toContain(c.source);
  });

  it("reports every camera offline with the gave_up cause once the server has given up, and revive starts it again", async () => {
    const client = make("crash");
    await client.setCameras(CAMERAS);
    const { token } = await client.process.ready();
    await vi.waitFor(() => expect(client.process.status).toBe("failed"), { timeout: 10_000, interval: 50 });
    const all = await client.status();
    expect(all.map((s) => [s.camera, s.state, s.lastError?.code, s.lastError?.cause])).toEqual([
      ["cam-1", "offline", "stream_error", "gave_up"],
      ["cam-2", "offline", "stream_error", "gave_up"],
    ]);
    expect(JSON.stringify(all)).not.toContain(token);
    expect(JSON.stringify(all)).not.toContain("s3cr3t");
    expect(await client.status("cam-2")).toHaveLength(1);

    const starts = () => client.process.logs().filter((l) => l.includes("stream server ready")).length;
    const before = starts();
    await client.revive();
    // A new server ran (this fake crashes again at once, so it may already be restarting).
    expect(starts()).toBe(before + 1);
    // Revive never starts a server that has not given up.
    const ok = make();
    await ok.revive();
    expect(ok.process.status).toBe("idle");
  });

  it("answers stream_error after close", async () => {
    const client = make();
    await client.status();
    await client.close();
    expect((await errorOf(client.status())).code).toBe("stream_error");
  });
});

describe("parseStatus", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const cam = (over: Record<string, unknown>) => ({
    id: "cam-1",
    state: "live",
    path: "webrtc",
    route: "lan",
    codec: "h264",
    width: 1280,
    height: 720,
    fps: 15,
    kbps: 900,
    viewers: 1,
    since: at,
    lastError: null,
    ...over,
  });

  it("copies only validated source counters from a live session", () => {
    const input = { missing: 3, incomplete: 1, reordered: 2, keyframes: 6, intervalMs: 2000 };
    const rows = parseStatus({ cameras: [
      cam({ input: { ...input, token: "ignored" } }), cam({ input: { ...input, missing: -1 } }),
      cam({ state: "offline", input }), cam({ input: { ...input, keyframes: NaN } }),
    ] });
    expect(rows.map(r => r.input)).toEqual([input, undefined, undefined, undefined]);
  });

  it("only propagates an explicit boolean for viewer demand", () => {
    const rows = parseStatus({ cameras: [cam({ onDemand: true }), cam({ onDemand: "false" })] });
    expect(rows.map(r => r.onDemand)).toEqual([true, undefined]);
  });

  it("accepts every route the contract names, direct included", () => {
    const out = parseStatus({ cameras: ["lan", "direct", "relay"].map((route) => cam({ route })) });
    expect(out.map((s) => s.route)).toEqual(["lan", "direct", "relay"]);
  });

  it("passes only known media failure causes from the server", () => {
    const cameras = ["video_stopped", "media_probe", "untrusted"].map(cause =>
      cam({ state: "offline", lastError: { code: "timeout", message: "m", at, cause } }));
    expect(parseStatus({ cameras }).map(s => s.lastError?.cause)).toEqual(["video_stopped", "media_probe", undefined]);
  });

  it("reads an unknown route as null", () => {
    expect(parseStatus({ cameras: [cam({ route: "tunnel" }), cam({ route: 3 })] }).map((s) => s.route)).toEqual([null, null]);
  });

  it("accepts every lastError code the contract names, expired included", () => {
    const codes = ["timeout", "auth", "unsupported", "expired", "stream_error"];
    const out = parseStatus({ cameras: codes.map((code) => cam({ state: "offline", lastError: { code, message: "m", at } })) });
    expect(out.map((s) => s.lastError?.code)).toEqual(codes);
  });

  it("reads an unknown lastError code as stream_error", () => {
    const out = parseStatus({ cameras: [cam({ state: "offline", lastError: { code: "connect_failed", message: "m", at } })] });
    expect(out[0]?.lastError).toEqual({ code: "stream_error", message: "m", at });
  });
});
