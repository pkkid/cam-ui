import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BackendError } from "../../errors";
import { RateLimiter, resetFromHeaders } from "./limiter";

describe("RateLimiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 5, 12, 0, 0));
  });
  afterEach(() => vi.useRealTimers());

  it("starts at most 30 requests per rolling minute by default, then the rest as the window moves", async () => {
    const limiter = new RateLimiter({ maxInFlight: 100 });
    let started = 0;
    const all = Array.from({ length: 35 }, () =>
      limiter.acquire().then((release) => {
        started++;
        release();
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toBe(30);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(started).toBe(30);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toBe(35);
    await Promise.all(all);
  });

  it("keeps at most maxInFlight requests in flight", async () => {
    const limiter = new RateLimiter({ maxInFlight: 2 });
    const releases: (() => void)[] = [];
    for (let i = 0; i < 4; i++) void limiter.acquire().then((r) => releases.push(r));
    await vi.advanceTimersByTimeAsync(0);
    expect(releases).toHaveLength(2);
    releases[0]?.();
    releases[0]?.(); // a second release is a no-op
    await vi.advanceTimersByTimeAsync(0);
    expect(releases).toHaveLength(3);
  });

  it("while paused, new and queued requests fail at once with rate_limited and the seconds left", async () => {
    const limiter = new RateLimiter({ perWindow: 1, maxInFlight: 5 });
    const first = await limiter.acquire();
    const queued = limiter.acquire();
    limiter.pause(90_000);
    await expect(queued).rejects.toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 90 } });
    await expect(limiter.acquire()).rejects.toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 90 } });
    first();
    vi.advanceTimersByTime(30_000);
    const err = await limiter.acquire().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackendError);
    expect((err as BackendError).detail?.retryAfterSec).toBe(60);
    expect((err as BackendError).message).toBe("Wyze is limiting requests. Try again in 1m.");
    vi.advanceTimersByTime(60_000);
    expect(limiter.pausedFor()).toBe(0);
    const release = await limiter.acquire();
    release();
  });

  it("a shorter pause never shortens a longer one", () => {
    const limiter = new RateLimiter();
    limiter.pause(60_000);
    limiter.pause(1_000);
    expect(limiter.pausedFor()).toBe(60_000);
  });

  it("runs writes one at a time, in order, even when one fails", async () => {
    vi.useRealTimers();
    const limiter = new RateLimiter();
    const order: string[] = [];
    const slow = (name: string, ms: number, fail = false) => () =>
      new Promise<string>((resolve, reject) =>
        setTimeout(() => {
          order.push(name);
          if (fail) reject(new Error(name));
          else resolve(name);
        }, ms),
      );
    const a = limiter.serial(slow("a", 30, true));
    const b = limiter.serial(slow("b", 1));
    await expect(a).rejects.toThrow("a");
    await expect(b).resolves.toBe("b");
    expect(order).toEqual(["a", "b"]);
  });

  it("uses an injected clock", () => {
    let now = 1_000;
    const limiter = new RateLimiter({ clock: () => now });
    limiter.pause(5_000);
    now += 4_000;
    expect(limiter.pausedFor()).toBe(1_000);
  });
});

describe("resetFromHeaders", () => {
  const now = Date.UTC(2026, 11, 5, 12, 0, 0);
  const h = (init: Record<string, string>) => new Headers(init);

  it("reads Retry-After as seconds or a date", () => {
    expect(resetFromHeaders(h({ "Retry-After": "45" }), now)).toBe(45_000);
    expect(resetFromHeaders(h({ "Retry-After": new Date(now + 10_000).toUTCString() }), now)).toBe(10_000);
  });

  it("reads X-RateLimit-Reset-By as a date or epoch ms", () => {
    expect(resetFromHeaders(h({ "X-RateLimit-Reset-By": new Date(now + 120_000).toUTCString() }), now)).toBe(120_000);
    expect(resetFromHeaders(h({ "X-RateLimit-Reset-By": String(now + 5_000) }), now)).toBe(5_000);
  });

  it("is null when neither is there or readable, and never negative", () => {
    expect(resetFromHeaders(h({}), now)).toBeNull();
    expect(resetFromHeaders(h({ "Retry-After": "soon" }), now)).toBeNull();
    expect(resetFromHeaders(h({ "X-RateLimit-Reset-By": new Date(now - 5_000).toUTCString() }), now)).toBe(0);
  });
});
