/**
 * Polling (`pollQuery`, what `useQuery` runs with `poll`), ported from Mesh
 * UI: readers of one query share one timer at the shortest interval any of
 * them asks for, the timer stops when the last reader goes, and a hidden
 * window pauses polling until it shows again (docs/ux/overview.md#live-refresh).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POLL } from "../../../core/poll";
import { pollQuery } from "./useCommand";

let calls: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  vi.stubGlobal("window", {
    cam: {
      execute: async (id: string) => {
        calls.push(id);
        return { ok: true, result: calls.length };
      },
      commands: async () => [],
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Past one interval plus its 10 percent jitter. */
const after = (sec: number) => vi.advanceTimersByTimeAsync(sec * 1100 + 1);

describe("pollQuery", () => {
  it("polls a query shown by several readers once per interval", async () => {
    const offs = [pollQuery("poll.shared", undefined, POLL.cameras), pollQuery("poll.shared", {}, POLL.cameras), pollQuery("poll.shared", undefined, POLL.cameras)];
    await after(POLL.cameras);
    expect(calls).toEqual(["poll.shared"]);
    await after(POLL.cameras);
    expect(calls).toEqual(["poll.shared", "poll.shared"]);
    offs.forEach((off) => off());
    await after(300);
    expect(calls).toHaveLength(2);
  });

  it("runs at the shortest interval asked for, and keeps going while any reader polls", async () => {
    const slow = pollQuery("poll.mixed", undefined, 300);
    const fast = pollQuery("poll.mixed", undefined, 60);
    await after(60);
    expect(calls).toHaveLength(1);
    fast();
    // The slow reader keeps the query polling, at its own interval once the running timer fires.
    await after(60);
    expect(calls).toHaveLength(2);
    await after(60);
    expect(calls).toHaveLength(2);
    await after(300);
    expect(calls).toHaveLength(3);
    slow();
    slow();
    await after(600);
    expect(calls).toHaveLength(3);
  });

  it("polls stream status every 2 seconds, as poll.ts says", async () => {
    const off = pollQuery("poll.streams", undefined, POLL.streams);
    await after(POLL.streams);
    await after(POLL.streams);
    expect(calls).toEqual(["poll.streams", "poll.streams"]);
    off();
  });

  it("pauses while the window is hidden, and fetches at once when it shows again", async () => {
    let state = "hidden";
    let onVisibility: (() => void) | null = null;
    vi.stubGlobal("document", {
      get visibilityState() {
        return state;
      },
      addEventListener: (type: string, l: () => void) => {
        if (type === "visibilitychange") onVisibility = l;
      },
    });
    const off = pollQuery("poll.hidden", undefined, 60);
    await after(600);
    expect(calls).toEqual([]);
    state = "visible";
    (onVisibility as (() => void) | null)?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["poll.hidden"]);
    await after(60);
    expect(calls).toEqual(["poll.hidden", "poll.hidden"]);
    off();
  });

  it("does not restart a running countdown when another reader mounts", async () => {
    const offs = [pollQuery("poll.remount", undefined, 60)];
    await vi.advanceTimersByTimeAsync(50_000);
    offs.push(pollQuery("poll.remount", undefined, 60));
    await vi.advanceTimersByTimeAsync(17_000);
    expect(calls).toEqual(["poll.remount"]);
    offs.forEach((off) => off());
  });
});
