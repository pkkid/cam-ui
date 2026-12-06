/**
 * The events hook's poll (one shared `event.list` query, 30 s on Events and
 * 60 s elsewhere) over a real demo engine behind a stubbed `window.cam`, the
 * renderer-side filters, and the per-computer last seen state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { demoEngine } from "../../../core/commands/testkit";
import type { EventView } from "../../../core/model";
import { pollQuery } from "~/app/useCommand";
import {
  EVENT_LIST_PARAMS,
  EVENTS_POLL_SEC,
  filterEvents,
  isUnseen,
  lastSeen,
  latestByCamera,
  markSeen,
  parseSeen,
  resetSeenMemory,
  SEEN_STORAGE_KEY,
  unseenCount,
  watchSeen,
} from "./events";

/** Past one interval plus its 10 percent jitter. */
const after = (sec: number) => vi.advanceTimersByTimeAsync(sec * 1100 + 1);

describe("events poll", () => {
  let calls: { id: string; params: unknown }[];
  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    const engine = demoEngine();
    vi.stubGlobal("window", {
      cam: {
        execute: (id: string, params?: unknown) => {
          calls.push({ id, params });
          return engine.execute(id, params);
        },
        commands: async () => engine.commands(),
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("polls every 60 s elsewhere and every 30 s while Events is open, as one shared query", async () => {
    expect(EVENTS_POLL_SEC).toEqual({ events: 30, elsewhere: 60 });
    // The wall and the topbar: one timer at 60 s.
    const elsewhere = [pollQuery("event.list", EVENT_LIST_PARAMS, EVENTS_POLL_SEC.elsewhere), pollQuery("event.list", { ...EVENT_LIST_PARAMS }, EVENTS_POLL_SEC.elsewhere)];
    await after(30);
    expect(calls).toHaveLength(0);
    await after(30);
    expect(calls).toHaveLength(1);
    // Events opens: the same query now polls every 30 s.
    const events = pollQuery("event.list", EVENT_LIST_PARAMS, EVENTS_POLL_SEC.events);
    await after(30);
    await after(30);
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.id === "event.list" && JSON.stringify(c.params) === JSON.stringify(EVENT_LIST_PARAMS))).toBe(true);
    events();
    elsewhere.forEach((off) => off());
  });

  it("asks event.list for every camera's events in one valid call", async () => {
    const res = await demoEngine().execute<EventView[]>("event.list", EVENT_LIST_PARAMS);
    expect(res.ok && res.result.length).toBeGreaterThan(20);
  });
});

const ev = (id: string, at: string, extra: Partial<EventView> = {}): EventView => ({ id, camera: "cam-a", at, type: "motion", durationSec: 10, hasClip: true, name: "Driveway", ...extra });
const EVENTS = [
  ev("4", "2026-12-05T11:00:00.000Z", { type: "person" }),
  ev("3", "2026-12-05T10:00:00.000Z", { camera: "cam-b", name: "Front door" }),
  ev("2", "2026-12-04T10:00:00.000Z"),
  ev("1", "2026-12-03T10:00:00.000Z", { camera: "cam-b", name: "Front door", type: "sound" }),
];

describe("filters", () => {
  it("filter by camera, type, since and search, keeping order", () => {
    expect(filterEvents(EVENTS, {}).map((e) => e.id)).toEqual(["4", "3", "2", "1"]);
    expect(filterEvents(EVENTS, { cameras: ["cam-b"] }).map((e) => e.id)).toEqual(["3", "1"]);
    expect(filterEvents(EVENTS, { types: ["motion"] }).map((e) => e.id)).toEqual(["3", "2"]);
    expect(filterEvents(EVENTS, { since: Date.parse("2026-12-05T00:00:00Z") }).map((e) => e.id)).toEqual(["4", "3"]);
    expect(filterEvents(EVENTS, { search: " front " }).map((e) => e.id)).toEqual(["3", "1"]);
    expect(filterEvents(EVENTS, { search: "SOUND" }).map((e) => e.id)).toEqual(["1"]);
    expect(filterEvents(EVENTS, { cameras: [], types: [] })).toHaveLength(4);
  });

  it("find each camera's newest event, of some types", () => {
    expect([...latestByCamera(EVENTS)].map(([c, e]) => [c, e.id])).toEqual([["cam-a", "4"], ["cam-b", "3"]]);
    expect(latestByCamera(EVENTS, ["motion"]).get("cam-a")?.id).toBe("2");
    expect(latestByCamera(EVENTS, ["sound"]).has("cam-a")).toBe(false);
  });
});

describe("last seen", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    resetSeenMemory();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("starts at the first read on a new computer, so old events are not unseen", () => {
    const now = Date.parse("2026-12-05T10:30:00Z");
    expect(lastSeen(now)).toBe("2026-12-05T10:30:00.000Z");
    expect(JSON.parse(store.get(SEEN_STORAGE_KEY) ?? "{}")).toEqual({ lastSeen: "2026-12-05T10:30:00.000Z" });
    // A later read keeps it.
    expect(lastSeen(now + 60_000)).toBe("2026-12-05T10:30:00.000Z");
    expect(unseenCount(EVENTS, lastSeen())).toBe(1);
    expect(isUnseen(EVENTS[0] as EventView, lastSeen())).toBe(true);
    expect(isUnseen(EVENTS[1] as EventView, lastSeen())).toBe(false);
  });

  it("opening Events marks everything seen, answers the previous visit and tells readers", () => {
    lastSeen(Date.parse("2026-12-04T00:00:00Z"));
    expect(unseenCount(EVENTS, lastSeen())).toBe(3);
    let told = 0;
    const off = watchSeen(() => told++);
    expect(markSeen(Date.parse("2026-12-05T12:00:00Z"))).toBe("2026-12-04T00:00:00.000Z");
    expect(told).toBe(1);
    expect(unseenCount(EVENTS, lastSeen())).toBe(0);
    // Never goes back in time (a clock change).
    markSeen(Date.parse("2026-12-01T00:00:00Z"));
    expect(lastSeen()).toBe("2026-12-05T12:00:00.000Z");
    expect(told).toBe(1);
    off();
  });

  it("keeps working in memory when storage refuses, and ignores a broken value", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => "{not json",
      setItem: () => {
        throw new Error("quota");
      },
    });
    expect(lastSeen(Date.parse("2026-12-05T10:30:00Z"))).toBe("2026-12-05T10:30:00.000Z");
    markSeen(Date.parse("2026-12-05T12:00:00Z"));
    expect(lastSeen()).toBe("2026-12-05T12:00:00.000Z");
    expect(parseSeen('{"lastSeen":"nope"}')).toBeNull();
    expect(parseSeen('{"lastSeen":"2026-12-05T08:00:00-02:00"}')).toBe("2026-12-05T10:00:00.000Z");
  });
});
