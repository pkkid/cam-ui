/**
 * Runs `cam-ui-streamd` as a child process, per the process contract in
 * docs/architecture/stream-server.md:
 *
 * - spawns it with `--listen 127.0.0.1:0 --parent-pid <pid>` and nothing
 *   secret in argv or env;
 * - reads the `{"ready":true,"port":N}` line from stdout;
 * - writes `hello` (a fresh random token per start) and the camera list on
 *   stdin, and resends the list when it changes;
 * - restarts it with backoff when it dies, at most 3 times a minute, then
 *   gives up and every call answers `stream_error`;
 * - stops it on close (stdin closed plus SIGTERM, or a `quit` line on
 *   Windows); `stop` does the same but lets the next call start it again
 *   (the last account signed out).
 *
 * It counts as ready once an authorized `GET /status` answers 200, since
 * the ready line comes before `hello`. Its stderr and our own lifecycle
 * notes go to a 500-line log, every line scrubbed of every token and
 * source URL ever sent before it is kept.
 *
 * Each camera list carries a sequence number (`seq`) that streamd echoes in
 * its `applied` log line once the list, sources included, is in `/status`;
 * `setCameras` resolves on that echo, so a caller knows new sources are in
 * use, not only the ids.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";

import { BackendError } from "../errors";
import { encodeMessage, parseAppliedLine, parseReadyLine, type StdinMessage, type StreamCamera } from "./protocol";

export const LOG_LINES = 500;
/** Restarts allowed inside the window before giving up. */
export const MAX_RESTARTS = 3;
export const RESTART_WINDOW_MS = 60_000;
export const READY_TIMEOUT_MS = 10_000;
export const STOP_TIMEOUT_MS = 3_000;
/** How long `setCameras` waits for streamd's `applied` echo before it gives up waiting. */
export const APPLIED_TIMEOUT_MS = 2_000;

export type StreamdOptions = {
  /** The binary, e.g. `resources/bin/cam-ui-streamd`. */
  command: string;
  /** Arguments before the contract's own (tests use this to run the fake under node). Never secrets. */
  args?: string[];
  /** Defaults to this process. */
  parentPid?: number;
  /** Delay before restart number `n` (0-based) inside the window. Default 500ms, 1s, 2s. */
  backoffMs?: (n: number) => number;
  readyTimeoutMs?: number;
  /** Called with each scrubbed log line. */
  onLog?: (line: string) => void;
  /** For tests. */
  now?: () => number;
};

export type Endpoint = { port: number; token: string };

type State = "idle" | "starting" | "running" | "restarting" | "failed" | "closed";

export const FAILED_MESSAGE = "The stream server stopped after repeated crashes.";
const START_MESSAGE = "The stream server did not start.";

export class StreamdProcess {
  private readonly opts: StreamdOptions;
  private state: State = "idle";
  private child: ChildProcess | null = null;
  private endpoint: Endpoint | null = null;
  /** Every token and source URL ever sent, so no log line from any child can carry one. */
  private readonly secrets = new Set<string>();
  private pending: Promise<Endpoint> | null = null;
  private cameras: StreamCamera[] = [];
  private restarts: number[] = [];
  /** When it last gave up after repeated crashes (epoch ms), or null. */
  private gaveUpAt: number | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private readonly log: string[] = [];
  /** Waiters for the next ready (or failure) while restarting. */
  private waiters: { resolve: (e: Endpoint) => void; reject: (e: unknown) => void }[] = [];
  /** `close()` was called: no `stop()` brings it back (only `start()`). */
  private closedForGood = false;
  /** The current list's sequence number (the last `setCameras`), and the highest one streamd has echoed. */
  private seq = 0;
  private appliedSeq = 0;
  /** `setCameras` callers waiting for their list's echo. */
  private appliedWaiters: { seq: number; done: () => void }[] = [];

  constructor(opts: StreamdOptions) {
    this.opts = opts;
  }

  /** The last log lines, oldest first. */
  logs(): string[] {
    return [...this.log];
  }

  /** The child's pid while it runs (tests). */
  get pid(): number | undefined {
    return this.child?.pid;
  }

  get status(): State {
    return this.state;
  }

  /** When it gave up after repeated crashes (epoch ms), while it stays given up; null otherwise. */
  get failedAt(): number | null {
    return this.state === "failed" ? this.gaveUpAt : null;
  }

  /** The port and token of a running server, starting it if needed. */
  ready(): Promise<Endpoint> {
    switch (this.state) {
      case "running":
        return Promise.resolve(this.endpoint as Endpoint);
      case "starting":
        return this.pending as Promise<Endpoint>;
      case "restarting":
        return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
      case "failed":
        return Promise.reject(new BackendError("stream_error", FAILED_MESSAGE));
      case "closed":
        return Promise.reject(new BackendError("stream_error", "The stream server is stopped."));
      case "idle":
        return this.spawnOnce();
    }
  }

  /** Starts it, or starts again after giving up. */
  start(): Promise<Endpoint> {
    this.closedForGood = false;
    if (this.state === "failed" || this.state === "closed") {
      this.state = "idle";
      this.restarts = [];
    }
    return this.ready();
  }

  /**
   * Stores the camera list and sends it if the server is up. A later start sends it too.
   * Resolves once streamd echoes the list's `seq` (it is in `/status`, sources included), at once when no
   * server is running, or after `APPLIED_TIMEOUT_MS` (an older streamd that never echoes). Never rejects.
   */
  setCameras(cameras: StreamCamera[], timeoutMs = APPLIED_TIMEOUT_MS): Promise<void> {
    this.cameras = cameras.map((c) => ({ ...c }));
    this.seq++;
    for (const c of cameras) if (c.source) this.secrets.add(c.source);
    if (this.state !== "running") return Promise.resolve();
    const seq = this.seq;
    const applied = new Promise<void>((resolve) => {
      const timer = setTimeout(() => finish(), timeoutMs);
      const finish = () => {
        clearTimeout(timer);
        this.appliedWaiters = this.appliedWaiters.filter((w) => w.done !== finish);
        resolve();
      };
      this.appliedWaiters.push({ seq, done: finish });
    });
    this.sendCameras();
    return applied;
  }

  /** The highest list sequence number streamd has echoed (tests). */
  get applied(): number {
    return this.appliedSeq;
  }

  /** Stops the server and any restart, for good (the app or CLI is quitting). */
  async close(): Promise<void> {
    this.closedForGood = true;
    await this.shutdown();
  }

  /**
   * Stops the server and any restart, and forgets the camera list; the next
   * call starts a new one (with the list sent by then). A `close()` meanwhile wins.
   */
  async stop(): Promise<void> {
    this.cameras = [];
    await this.shutdown();
    if (!this.closedForGood && this.state === "closed") {
      this.state = "idle";
      this.restarts = [];
    }
  }

  private async shutdown(): Promise<void> {
    this.state = "closed";
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.flushWaiters(new BackendError("stream_error", "The stream server is stopped."));
    for (const w of [...this.appliedWaiters]) w.done();
    const child = this.child;
    this.child = null;
    this.endpoint = null;
    // A child that never spawned (pid undefined) emits no exit.
    if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(kill);
        resolve();
      };
      child.once("exit", done);
      child.once("close", done);
      const kill = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
      try {
        if (process.platform === "win32") child.stdin?.write(encodeMessage({ type: "quit" }));
        child.stdin?.end();
      } catch {
        // stdin already closed
      }
      if (process.platform !== "win32") child.kill("SIGTERM");
    });
    this.note("info", "stream server stopped");
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  private spawnOnce(): Promise<Endpoint> {
    this.state = "starting";
    const token = randomBytes(32).toString("hex");
    this.secrets.add(token);
    const p = this.launch(token).then(
      (endpoint) => {
        if (this.state !== "starting") throw new BackendError("stream_error", "The stream server is stopped.");
        this.state = "running";
        this.endpoint = endpoint;
        // A setCameras() during the readiness probe only updated the cache: send the latest list.
        this.sendCameras();
        this.pending = null;
        this.flushWaiters(null, endpoint);
        return endpoint;
      },
      (err: unknown) => {
        this.pending = null;
        if (this.state === "starting") this.onDeath("start failed");
        throw err instanceof BackendError ? err : new BackendError("stream_error", START_MESSAGE);
      },
    );
    this.pending = p;
    // A rejected start with no caller (a restart) must not be unhandled.
    p.catch(() => {});
    return p;
  }

  private launch(token: string): Promise<Endpoint> {
    const args = [...(this.opts.args ?? []), "--listen", "127.0.0.1:0", "--parent-pid", String(this.opts.parentPid ?? process.pid)];
    // No secret is in the environment: the token and source URLs go on stdin only.
    const child = spawn(this.opts.command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    child.stdin.on("error", () => {});

    createInterface({ input: child.stderr }).on("line", (line) => this.keep(line));

    return new Promise<Endpoint>((resolve, reject) => {
      let settled = false;
      const fail = (why: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.note("error", why);
        child.kill("SIGKILL");
        reject(new BackendError("stream_error", START_MESSAGE));
      };
      const timer = setTimeout(() => fail("stream server did not print its ready line in time"), this.opts.readyTimeoutMs ?? READY_TIMEOUT_MS);
      const stdout = createInterface({ input: child.stdout });
      let gotReady = false;
      stdout.on("line", (line) => {
        if (settled || gotReady) return;
        const ready = parseReadyLine(line);
        if (!ready) return fail("stream server printed something other than its ready line");
        gotReady = true;
        this.send({ type: "hello", token }, child);
        this.sendCameras(child);
        // The ready line comes before hello, so wait until the server takes the token.
        void this.untilAuthorized(ready.port, token, () => settled).then(() => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.note("info", "stream server ready", { port: ready.port });
          resolve({ port: ready.port, token });
        });
      });
      child.once("error", () => {
        if (this.child === child) this.child = null;
        fail("stream server could not be started");
      });
      child.once("exit", (code, signal) => {
        if (!settled) return fail(`stream server exited before it was ready (${code ?? signal})`);
        if (this.child === child) {
          this.note("warn", "stream server exited", { code, signal });
          this.child = null;
          this.endpoint = null;
          if (this.state === "running") this.onDeath("exited");
        }
      });
    });
  }

  /** Resolves once `GET /status` answers 200 with this token, or when `stop()` turns true. */
  private async untilAuthorized(port: number, token: string, stop: () => boolean): Promise<void> {
    while (!stop()) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/status`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(1_000) });
        await res.body?.cancel().catch(() => {});
        if (res.ok) return;
      } catch {
        // not listening yet, or it died: the exit handler or the ready timeout ends this
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  /** Replaces every token and source URL ever sent (raw or JSON-escaped) with `[redacted]`. */
  redact(text: string): string {
    let safe = text;
    for (const s of this.secrets) {
      for (const form of new Set([s, JSON.stringify(s).slice(1, -1)])) safe = safe.split(form).join("[redacted]");
    }
    return safe;
  }

  /** It died: restart with backoff, or give up after too many restarts in the window. */
  private onDeath(why: string): void {
    const now = this.now();
    this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
    if (this.restarts.length >= MAX_RESTARTS) {
      this.state = "failed";
      this.gaveUpAt = now;
      this.note("error", "stream server gave up after repeated crashes", { restarts: this.restarts.length, why });
      this.flushWaiters(new BackendError("stream_error", FAILED_MESSAGE));
      return;
    }
    const n = this.restarts.length;
    this.restarts.push(now);
    const delay = this.opts.backoffMs ? this.opts.backoffMs(n) : 500 * 2 ** n;
    this.state = "restarting";
    this.note("warn", "stream server restarting", { attempt: n + 1, delayMs: delay });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.state === "restarting") void this.spawnOnce().catch(() => {});
    }, delay);
  }

  /** streamd echoed a list's `seq`: every caller waiting on that list or an older one is done. */
  private onApplied(seq: number): void {
    if (seq > this.appliedSeq) this.appliedSeq = seq;
    for (const w of [...this.appliedWaiters]) if (w.seq <= seq) w.done();
  }

  private flushWaiters(err: unknown, endpoint?: Endpoint): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) {
      if (endpoint) w.resolve(endpoint);
      else w.reject(err);
    }
  }

  private sendCameras(child: ChildProcess | null = this.child): void {
    this.send({ type: "cameras", cameras: this.cameras, seq: this.seq }, child);
  }

  private send(msg: StdinMessage, child: ChildProcess | null = this.child): void {
    try {
      child?.stdin?.write(encodeMessage(msg));
    } catch {
      // The exit handler deals with a dead child.
    }
  }

  private note(level: "info" | "warn" | "error", msg: string, extra: Record<string, unknown> = {}): void {
    this.keep(JSON.stringify({ level, src: "engine", msg, ...extra }));
  }

  /** Scrubs a line of the token and every source URL, then keeps it. */
  private keep(line: string): void {
    const seq = parseAppliedLine(line);
    if (seq !== null) this.onApplied(seq);
    const safe = this.redact(line);
    this.log.push(safe);
    if (this.log.length > LOG_LINES) this.log.splice(0, this.log.length - LOG_LINES);
    this.opts.onLog?.(safe);
  }
}
