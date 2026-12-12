/**
 * The Wyze request budget, shared by every request of one client: about 30
 * requests per rolling minute in total, a few in flight, writes one at a
 * time in order, and a pause when Wyze says to slow down (HTTP 429, its
 * rate-limit code, or `X-RateLimit-Remaining: 0`). While paused, every new
 * request fails at once with `rate_limited` and the seconds left, so nothing
 * hammers Wyze and the UI can show a countdown. Time comes from the injected
 * clock; waits use the global timers, so tests drive both with fake timers.
 * See docs/architecture/wyze-client.md#requests.
 */

import { rateLimited } from "./errors";

export type LimiterOptions = {
  /** Requests per rolling window. Default 30. */
  perWindow?: number;
  /** Window length in ms. Default 60 000. */
  windowMs?: number;
  /** Requests in flight at once. Default 4. */
  maxInFlight?: number;
  /** Epoch ms. Default Date.now. */
  clock?: () => number;
};

type Waiter = { resolve: (release: () => void) => void; reject: (err: unknown) => void };

export const DEFAULT_PER_WINDOW = 30;
export const DEFAULT_WINDOW_MS = 60_000;

export class RateLimiter {
  readonly perWindow: number;
  readonly windowMs: number;
  readonly maxInFlight: number;
  private readonly clock: () => number;

  private readonly started: number[] = [];
  private readonly queue: Waiter[] = [];
  private inFlight = 0;
  private pausedUntil = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(options: LimiterOptions = {}) {
    this.perWindow = options.perWindow ?? DEFAULT_PER_WINDOW;
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.maxInFlight = options.maxInFlight ?? 4;
    this.clock = options.clock ?? (() => Date.now());
  }

  /**
   * Waits for a slot for one HTTP attempt and returns its release function.
   * Fails with `rate_limited` while Wyze's pause lasts.
   */
  acquire(): Promise<() => void> {
    const left = this.pausedFor();
    if (left > 0) return Promise.reject(rateLimited(left / 1000));
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.pump();
    });
  }

  /** Runs `fn` after every earlier write has finished: writes go one at a time, in order. */
  serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(fn, fn);
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  /** Pauses every request for `ms` (Wyze's reset time). Queued requests fail with `rate_limited`. */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, this.clock() + Math.max(0, ms));
    const left = this.pausedFor();
    if (left <= 0) return;
    const waiting = this.queue.splice(0);
    for (const w of waiting) w.reject(rateLimited(left / 1000));
  }

  /** Remaining pause in ms, 0 when not paused. */
  pausedFor(): number {
    return Math.max(0, this.pausedUntil - this.clock());
  }

  /** Optional work must fit immediately and leave room for playback and events. */
  hasSpareBudget(): boolean {
    const cutoff = this.clock() - this.windowMs;
    return this.pausedFor() === 0 && this.queue.length === 0 && this.inFlight < this.maxInFlight &&
      this.started.filter((time) => time > cutoff).length + 2 < this.perWindow;
  }

  private pump(): void {
    const now = this.clock();
    while (this.started.length && (this.started[0] ?? 0) <= now - this.windowMs) this.started.shift();

    while (this.queue.length && this.inFlight < this.maxInFlight && this.started.length < this.perWindow) {
      const waiter = this.queue.shift() as Waiter;
      this.inFlight++;
      this.started.push(now);
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        this.inFlight--;
        this.pump();
      });
    }

    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.queue.length || this.inFlight >= this.maxInFlight) return;
    const wakeAt = (this.started[0] ?? now) + this.windowMs;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.pump();
      },
      Math.max(1, wakeAt - now),
    );
  }
}

/**
 * How long Wyze asks us to wait, in ms, from its headers: `Retry-After`
 * (seconds or an HTTP date) or `X-RateLimit-Reset-By` (a date). null when
 * neither is there or readable.
 */
export function resetFromHeaders(headers: Headers, now: number): number | null {
  const retry = headers.get("retry-after")?.trim();
  if (retry) {
    if (/^\d+(\.\d+)?$/.test(retry)) return Math.round(Number(retry) * 1000);
    const at = Date.parse(retry);
    if (!Number.isNaN(at)) return Math.max(0, at - now);
  }
  const resetBy = headers.get("x-ratelimit-reset-by")?.trim();
  if (resetBy) {
    const at = /^\d{12,}$/.test(resetBy) ? Number(resetBy) : Date.parse(resetBy);
    if (!Number.isNaN(at)) return Math.max(0, at - now);
  }
  return null;
}
