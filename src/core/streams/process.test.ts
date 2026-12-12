import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { crash, FAKE_CAMERAS as CAMERAS, fakeOptions, seen } from "../../../test/fake-streamd/server";
import { BackendError } from "../errors";
import { MAX_RESTARTS, StreamdProcess, type StreamdOptions } from "./process";

/**
 * A stand-in streamd that echoes each camera list's `seq` in an `applied` log line after `delay` ms
 * (or never, with `echo` false): just enough of the contract for `setCameras` to wait on.
 */
const echoing = (echo: boolean, delay = 0): StreamdOptions => ({
  command: process.execPath,
  args: [
    "-e",
    `const readline = require("node:readline");
let token = null;
process.stdout.write(JSON.stringify({ready: true, protocol: 2}) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.type === "hello") token = m.token;
  if (m.type === "request") process.stdout.write(JSON.stringify({ id: m.id, status: token === m.token ? 200 : 401 }) + "\\n");
  if (m.type === "cameras" && ${echo}) setTimeout(() => process.stderr.write(JSON.stringify({ event: "applied", seq: m.seq }) + "\\n"), ${delay});
});
process.stdin.on("end", () => process.exit(0));`,
    "--",
  ],
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** How many restarts the process has logged: only grows, so a wait on it never misses a short state. */
const restarts = (proc: StreamdProcess): number => proc.logs().filter((l) => l.includes("stream server restarting")).length;
/** Slow machines (Windows CI) spawn node slowly: generous, since each wait ends as soon as it holds. */
const SLOW = { timeout: 15_000, interval: 25 };

const open: StreamdProcess[] = [];
const make = (opts: StreamdOptions): StreamdProcess => {
  const p = new StreamdProcess(opts);
  open.push(p);
  return p;
};

afterEach(async () => {
  await Promise.all(open.splice(0).map((p) => p.close()));
});

describe("StreamdProcess", () => {
  it("starts the server, reads the ready line and sends hello and the cameras on stdin", async () => {
    const proc = make(fakeOptions());
    proc.setCameras(CAMERAS);
    const ep = await proc.ready();
    expect(ep).not.toHaveProperty("port");
    expect(ep.token).toMatch(/^[0-9a-f]{64}$/);
    expect(proc.status).toBe("running");

    // Ready means the server took the token; the camera line follows on stdin and may land a moment later (Windows CI once saw it still empty).
    await vi.waitFor(async () => expect((await seen(ep)).cameras).toEqual(["cam-1", "cam-2"]), { timeout: 2_000 });
    const s = await seen(ep);
    expect(s.hello).toBe(true);
    // Nothing secret in argv or the environment.
    expect(s.argv).toEqual(["--mode", "normal", "--parent-pid", String(process.pid)]);
    expect(s.secretInEnv).toBe(false);
    // A second ready() reuses the running server.
    expect(await proc.ready()).toEqual(ep);
  });

  it("keeps status responsive during a blocked call and ignores a late reply", async () => {
    const proc = make(fakeOptions());
    const ep = await proc.ready();
    const late = ep.request({ method: "GET", path: "/__fake/late" }, 30);
    const expired = expect(late).rejects.toThrow("did not answer");
    const slow = ep.request({ method: "GET", path: "/__fake/late" });
    const status = await ep.request({ method: "GET", path: "/status" });
    expect(await status.json()).toEqual({ cameras: [] });
    await expired;
    expect(await (await slow).text()).toBe("late");
    expect((await seen(ep)).hello).toBe(true);
  });

  it("bounds pending requests, fails them on exit and never replays them", async () => {
    const proc = make(fakeOptions());
    const ep = await proc.ready();
    const pending = Array.from({ length: 64 }, () => ep.request({ method: "POST", path: "/__fake/hang" }));
    const settled = Promise.allSettled(pending);
    await expect(ep.request({ method: "GET", path: "/status" })).rejects.toThrow("did not answer");
    process.kill(proc.pid!, "SIGKILL");
    expect((await settled).every(r => r.status === "rejected")).toBe(true);
    await vi.waitFor(() => expect(restarts(proc)).toBe(1), SLOW);
    const fresh = await proc.ready();
    expect((await seen(fresh)).requests.some(r => r.path.includes("hang"))).toBe(false);
    await expect(ep.request({ method: "GET", path: "/status" })).rejects.toThrow();
  });

  it("resends the camera list when it changes", async () => {
    const proc = make(fakeOptions());
    const ep = await proc.ready();
    expect((await seen(ep)).cameras).toEqual([]);
    proc.setCameras(CAMERAS);
    await vi.waitFor(async () => expect((await seen(ep)).cameras).toEqual(["cam-1", "cam-2"]));
    proc.setCameras(CAMERAS.slice(1));
    await vi.waitFor(async () => expect((await seen(ep)).cameras).toEqual(["cam-2"]));
  });

  it("restarts after a crash with a new token and the same cameras", async () => {
    const proc = make(fakeOptions());
    proc.setCameras(CAMERAS);
    const first = await proc.ready();
    const firstPid = proc.pid as number;
    await crash(first);
    // The restart is logged when the exit is seen: wait for that, not for a state that may already have passed.
    await vi.waitFor(() => expect(restarts(proc)).toBe(1), SLOW);
    const second = await proc.ready();
    expect(proc.status).toBe("running");
    expect(proc.pid).not.toBe(firstPid);
    expect(second.token).not.toBe(first.token);
    // The list goes on stdin after the new token; the server may apply it a moment after ready().
    await vi.waitFor(async () => expect((await seen(second)).cameras).toEqual(["cam-1", "cam-2"]), SLOW);
  });

  it(`gives up after ${MAX_RESTARTS} restarts in a minute and answers stream_error`, async () => {
    const onLog = vi.fn();
    const proc = make(fakeOptions("crash", { onLog }));
    await proc.ready();
    await vi.waitFor(() => expect(proc.status).toBe("failed"), SLOW);
    expect(restarts(proc)).toBe(MAX_RESTARTS);
    const err = await proc.ready().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackendError);
    expect((err as BackendError).code).toBe("stream_error");
    expect(onLog).toHaveBeenCalledWith(expect.stringContaining("gave up"));
    // start() tries again from scratch.
    await proc.start();
  });

  it("counts restarts in a sliding minute, so occasional crashes never give up", async () => {
    let now = 0;
    const proc = make(fakeOptions("normal", { now: () => now }));
    for (let i = 0; i < MAX_RESTARTS + 2; i++) {
      await crash(await proc.ready());
      await vi.waitFor(() => expect(restarts(proc)).toBe(i + 1), SLOW);
      now += 61_000;
    }
    await proc.ready();
    expect(proc.status).toBe("running");
  });

  it("fails to start without a ready line, or with a bad one", async () => {
    for (const mode of ["no-ready", "garbage"]) {
      const proc = make(fakeOptions(mode, { readyTimeoutMs: 500, backoffMs: () => 60_000 }));
      const err = await proc.ready().catch((e: unknown) => e);
      expect((err as BackendError).code).toBe("stream_error");
      expect(proc.status).toBe("restarting");
    }
  });

  it("fails to start a missing binary with stream_error", async () => {
    const proc = make({ command: resolve(__dirname, "no-such-streamd-M2.3"), backoffMs: () => 60_000 });
    const err = await proc.ready().catch((e: unknown) => e);
    expect((err as BackendError).code).toBe("stream_error");
    await proc.close();
    expect(proc.status).toBe("closed");
  });

  it("waits until the server has taken the token before it is ready", async () => {
    const proc = make(fakeOptions("slow-hello"));
    proc.setCameras(CAMERAS);
    const ep = await proc.ready();
    const res = await ep.request({ method: "GET", path: "/status" });
    expect(res.status).toBe(200);
  });

  it("sends a camera list set while it was starting", async () => {
    const proc = make(fakeOptions("slow-hello"));
    proc.setCameras(CAMERAS);
    const starting = proc.ready();
    await vi.waitFor(() => expect(proc.pid).toBeDefined());
    await new Promise((r) => setTimeout(r, 100));
    expect(proc.status).toBe("starting");
    proc.setCameras(CAMERAS.slice(1));
    const ep = await starting;
    await vi.waitFor(async () => expect((await seen(ep)).cameras).toEqual(["cam-2"]), { timeout: 2_000 });
  });

  it("redacts tokens from earlier starts and URLs no longer sent, raw or JSON-escaped", async () => {
    const proc = make(fakeOptions());
    proc.setCameras(CAMERAS);
    const first = await proc.ready();
    await crash(first);
    await vi.waitFor(() => expect(proc.status).not.toBe("running"));
    await proc.ready();
    proc.setCameras([]);
    const quoted = { id: "cam-3", source: 'rtsp://user:p"w@192.0.2.12/live', path: null, quality: "hd" as const };
    proc.setCameras([quoted]);
    const line = `${first.token} ${CAMERAS[0]?.source} ${JSON.stringify({ u: quoted.source })}`;
    expect(proc.redact(line)).toBe('[redacted] [redacted] {"u":"[redacted]"}');
  });

  it("stops the server on close and does not restart it", async () => {
    const proc = make(fakeOptions());
    await proc.ready();
    const pid = proc.pid as number;
    expect(alive(pid)).toBe(true);
    await proc.close();
    expect(alive(pid)).toBe(false);
    expect(proc.status).toBe("closed");
    expect(((await proc.ready().catch((e: unknown) => e)) as BackendError).code).toBe("stream_error");
  });

  describe("the camera list's sequence number", () => {
    it("resolves setCameras on streamd's echo of that list's seq, not before", async () => {
      const proc = make(echoing(true, 150));
      await proc.ready();
      const start = Date.now();
      const first = proc.setCameras(CAMERAS);
      const second = proc.setCameras(CAMERAS.slice(1));
      let secondDone = false;
      void second.then(() => (secondDone = true));
      await first;
      expect(Date.now() - start).toBeGreaterThanOrEqual(100);
      await second;
      expect(secondDone).toBe(true);
      // Each list got its own number, echoed in order: the last one is what streamd has now.
      expect(proc.applied).toBeGreaterThanOrEqual(2);
      const before = proc.applied;
      await proc.setCameras([]);
      expect(proc.applied).toBe(before + 1);
    });

    it("stops waiting after its timeout for a streamd that never echoes, and at once with no server running", async () => {
      const silent = make(echoing(false));
      const idle = Date.now();
      await silent.setCameras(CAMERAS);
      expect(Date.now() - idle).toBeLessThan(100);
      await silent.ready();
      const start = Date.now();
      await silent.setCameras(CAMERAS, 200);
      expect(Date.now() - start).toBeGreaterThanOrEqual(150);
      expect(silent.applied).toBe(0);
    });

    it("lets a pending wait go when the server stops", async () => {
      const proc = make(echoing(false));
      await proc.ready();
      const waiting = proc.setCameras(CAMERAS, 60_000);
      await proc.stop();
      await waiting;
    });
  });

  it("keeps stderr in the log with the token and source URLs scrubbed", async () => {
    const lines: string[] = [];
    const proc = make(fakeOptions("leaky", { onLog: (l) => lines.push(l) }));
    proc.setCameras(CAMERAS);
    const ep = await proc.ready();
    await vi.waitFor(() => expect(proc.logs().filter((l) => l.includes("[redacted]")).length).toBeGreaterThanOrEqual(3));
    const all = [...proc.logs(), ...lines].join("\n");
    expect(all).toContain("cam-1");
    expect(all).not.toContain(ep.token);
    for (const c of CAMERAS) {
      expect(all).not.toContain(c.source);
      expect(all).not.toContain("s3cr3t");
    }
  });
});
