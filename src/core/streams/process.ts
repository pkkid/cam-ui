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
 *   Windows).
 *
 * Its stderr and our own lifecycle notes go to a 500-line log. Every line is
 * scrubbed of the token and source URLs before it is kept.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";

import { BackendError } from "../errors";
import { encodeMessage, parseReadyLine, type StdinMessage, type StreamCamera } from "./protocol";

export const LOG_LINES = 500;
/** Restarts allowed inside the window before giving up. */
export const MAX_RESTARTS = 3;
export const RESTART_WINDOW_MS = 60_000;
export const READY_TIMEOUT_MS = 10_000;
export const STOP_TIMEOUT_MS = 3_000;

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

const FAILED_MESSAGE = "The stream server stopped after repeated crashes.";
const START_MESSAGE = "The stream server did not start.";

export class StreamdProcess {
  private readonly opts: StreamdOptions;
  private state: State = "idle";
  private child: ChildProcess | null = null;
  private endpoint: Endpoint | null = null;
  /** The current start's token, known before the ready line so early stderr is scrubbed too. */
  private token: string | null = null;
  private pending: Promise<Endpoint> | null = null;
  private cameras: StreamCamera[] = [];
  private restarts: number[] = [];
  private restartTimer: NodeJS.Timeout | null = null;
  private readonly log: string[] = [];
  /** Waiters for the next ready (or failure) while restarting. */
  private waiters: { resolve: (e: Endpoint) => void; reject: (e: unknown) => void }[] = [];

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
    if (this.state === "failed" || this.state === "closed") {
      this.state = "idle";
      this.restarts = [];
    }
    return this.ready();
  }

  /** Stores the camera list and sends it if the server is up. A later start sends it too. */
  setCameras(cameras: StreamCamera[]): void {
    this.cameras = cameras.map((c) => ({ ...c }));
    if (this.state === "running") this.send({ type: "cameras", cameras: this.cameras });
  }

  /** Stops the server and any restart. */
  async close(): Promise<void> {
    this.state = "closed";
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.flushWaiters(new BackendError("stream_error", "The stream server is stopped."));
    const child = this.child;
    this.child = null;
    this.endpoint = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(kill);
        resolve();
      };
      child.once("exit", done);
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
    this.token = token;
    const p = this.launch(token).then(
      (endpoint) => {
        if (this.state !== "starting") throw new BackendError("stream_error", "The stream server is stopped.");
        this.state = "running";
        this.endpoint = endpoint;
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
      stdout.on("line", (line) => {
        if (settled) return;
        const ready = parseReadyLine(line);
        if (!ready) return fail("stream server printed something other than its ready line");
        settled = true;
        clearTimeout(timer);
        this.send({ type: "hello", token }, child);
        this.send({ type: "cameras", cameras: this.cameras }, child);
        this.note("info", "stream server ready", { port: ready.port });
        resolve({ port: ready.port, token });
      });
      child.once("error", () => fail("stream server could not be started"));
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

  /** It died: restart with backoff, or give up after too many restarts in the window. */
  private onDeath(why: string): void {
    const now = this.now();
    this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
    if (this.restarts.length >= MAX_RESTARTS) {
      this.state = "failed";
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

  private flushWaiters(err: unknown, endpoint?: Endpoint): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) {
      if (endpoint) w.resolve(endpoint);
      else w.reject(err);
    }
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
    let safe = line;
    const token = this.token;
    const secrets = [...(token ? [token] : []), ...this.cameras.map((c) => c.url)].filter((s) => s.length > 0);
    for (const s of secrets) safe = safe.split(s).join("[redacted]");
    this.log.push(safe);
    if (this.log.length > LOG_LINES) this.log.splice(0, this.log.length - LOG_LINES);
    this.opts.onLog?.(safe);
  }
}
