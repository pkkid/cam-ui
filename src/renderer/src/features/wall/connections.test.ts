import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionQueue, currentTransport, watchTransport } from "./connections";
import { QualityWatch } from "./adaptiveQuality";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("connection scheduling", () => {
  it("staggers wall offers, drops queued unmounts and reserves the selected camera slot", async () => {
    vi.useFakeTimers();
    const queue = new ConnectionQueue();
    const order: number[] = [];
    const done: Array<() => void> = [];
    const offer = (n: number) => () => new Promise<void>(resolve => {
      order.push(n);
      done[n] = resolve;
    });
    queue.add(false, offer(1));
    const remove = queue.add(false, offer(2));
    queue.add(false, offer(3));
    queue.add(false, offer(4));
    queue.add(false, offer(5));
    remove();
    await vi.advanceTimersByTimeAsync(119);
    expect(order).toEqual([1]);
    await vi.advanceTimersByTimeAsync(500);
    expect(order).toEqual([1, 3, 4]);
    queue.add(true, offer(6));
    expect(order).toEqual([1, 3, 4, 6]);
    done[6]!();
    done[3]!();
    await vi.advanceTimersByTimeAsync(1);
    expect(order).toEqual([1, 3, 4, 6, 5]);
    done.forEach(resolve => resolve());
  });

  it("holds through suspend, coalesces network changes and unsubscribes", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", new EventTarget());
    const monitor = watchTransport();
    monitor.change("suspend");
    window.dispatchEvent(new Event("offline"));
    vi.advanceTimersByTime(5000);
    expect(currentTransport().suspended).toBe(true);
    monitor.change("resume");
    vi.advanceTimersByTime(800);
    window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(800);
    expect(currentTransport().suspended).toBe(true);
    vi.advanceTimersByTime(200);
    const awake = currentTransport();
    expect(awake.suspended).toBe(false);
    monitor.stop();
    window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(5000);
    expect(currentTransport()).toBe(awake);
  });
});

describe("temporary stream quality", () => {
  const sample = (missing: number, reordered = 0) => ({
    input: { missing, reordered, incomplete: missing, keyframes: 10, intervalMs: 2000 },
    state: "live" as const, height: 360, lastError: null, since: "session",
  });
  it("ignores reorder, reduces on repeated damage and requires 30 continuous healthy seconds", () => {
    const w = new QualityWatch();
    expect(w.update(sample(0), true, 0)).toBe(false);
    expect(w.update(sample(0, 4), true, 2000)).toBe(false);
    expect(w.update(sample(1), true, 4000)).toBe(false);
    expect(w.update(sample(2), true, 6000)).toBe(true);
    expect(w.update(sample(2), true, 8000)).toBe(true);
    expect(w.update(sample(2), true, 48000)).toBe(true);
    for (let t = 50000; t < 80000; t += 2000) expect(w.update(sample(2), true, t)).toBe(true);
    expect(w.update(sample(2), true, 80000)).toBe(false);
  });
  it("ignores duplicate failures and unrelated sessions", () => {
    const w = new QualityWatch();
    const failed = { ...sample(1), state: "offline" as const, lastError: { code: "timeout", message: "", at: "a" } };
    expect(w.update(failed, false, 0)).toBe(false);
    expect(w.update(failed, false, 2000)).toBe(false);
    expect(w.update({ ...sample(10), since: "new" }, true, 4000)).toBe(false);
    expect(w.update({ ...failed, lastError: { ...failed.lastError, at: "b" } }, false, 6000)).toBe(true);
  });
});
