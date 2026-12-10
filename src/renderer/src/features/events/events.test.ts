/**
 * The Events view (M5.6) over the demo backend: the route and its params,
 * the filters, day grouping, keyboard selection, the unseen dot and marking
 * seen, the hero, Save clip and the empty states. Components render to
 * static markup in node; data comes from `engine.execute` on demo.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDemoBackend } from "../../../../core/demo";
import { demoEngine, runOk } from "../../../../core/commands/testkit";
import { eventMediaRef } from "../../../../core/commands/event";
import type { Engine } from "../../../../core/engine";
import type { CameraView, EventView } from "../../../../core/model";

// The view pulls in the router, the topbar and the bridge, which need a window: stand them in.
const bridge = vi.hoisted(() => ({ engine: null as Engine | null, toasts: [] as Array<{ kind: string; title: string; detail?: string }> }));
vi.mock("~/app/router", async () => {
  const { createElement: h } = await import("react");
  return { navigate: () => {}, pathFor: (id: string, p: Record<string, string> = {}) => `/${id}/${p.id ?? ""}`, Link: ({ to, ...p }: { to: string }) => h("a", { href: `#${to}`, ...p }) };
});
vi.mock("~/features/shell/TopBar", () => ({ useTopBarUpdated: () => {}, useTopBarPollEvery: () => {} }));
vi.mock("~/app/useCommand", () => ({
  execute: (id: string, params?: unknown) => (bridge.engine as Engine).execute(id, params),
  useQuery: () => ({ data: undefined, error: null, loading: false, fetchedAt: null, fading: false, refetch: async () => ({}) }),
}));
vi.mock("~/components/ui/toast", () => ({
  toast: {
    success: (title: string, o: { detail?: string } = {}) => bridge.toasts.push({ kind: "success", title, ...o }),
    error: (title: string, o: { detail?: string } = {}) => bridge.toasts.push({ kind: "error", title, ...o }),
  },
}));

const { ROUTES, PAGES } = await import("~/app/routes");
// The real router, for its matchPath and pathFor, over a bare window.
vi.stubGlobal("window", { location: { hash: "#/events" }, history: { replaceState: () => {} }, addEventListener: () => {} });
const { matchPath, pathFor } = await vi.importActual<typeof import("~/app/router")>("~/app/router");
const { EVENT_TYPE_COLOR } = await import("~/lib/chartColors");
const { filterEvents, lastSeen, markSeen, resetSeenMemory, unseenCount, SEEN_STORAGE_KEY } = await import("~/lib/events");
const F = await import("./EventFilters");
const L = await import("./EventList");
const H = await import("./EventsHero");
const P = await import("./EventPlayer");
const V = await import("./EventsView");

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const NOW = Date.now();
const HOUR = 3_600_000;
const CLIPS = path.join(import.meta.dirname, "..", "..", "..", "..", "..", "test", "fixtures", "demo");

const iso = (t: number) => new Date(t).toISOString();
const ev = (id: string, at: number, extra: Partial<EventView> = {}): EventView => ({ id, camera: "cam-a", at: iso(at), type: "motion", durationSec: 12, hasClip: true, name: "Driveway", ...extra });

async function demo(): Promise<{ engine: Engine; events: EventView[]; cameras: CameraView[] }> {
  const engine = demoEngine({ backend: createDemoBackend({ clipsDir: CLIPS }) });
  const events = await runOk<EventView[]>("event.list", { limit: 1000 }, engine);
  const cameras = await runOk<CameraView[]>("camera.list", undefined, engine);
  return { engine, events, cameras };
}

describe("the route", () => {
  it("is #/events under Cameras in the reading column, with a built page in place of Coming soon", () => {
    expect(ROUTES.find((r) => r.id === "events")).toMatchObject({ path: "/events", parent: "wall" });
    expect(ROUTES.find((r) => r.id === "events")?.fullWidth).toBeUndefined();
    expect(PAGES.events).toBeDefined();
  });

  it("takes ?camera= and ?event= as params, and builds those links", () => {
    expect(matchPath("/events?camera=cam%201&event=e9")).toMatchObject({ route: { id: "events" }, params: { camera: "cam 1", event: "e9" }, path: "/events?camera=cam+1&event=e9" });
    expect(matchPath("/events")?.params).toEqual({});
    // A path segment wins over a query value of the same name.
    expect(matchPath("/camera/abc?id=zzz")?.params).toEqual({ id: "abc" });
    expect(pathFor("events", { camera: "c1", event: "e1" })).toBe("/events?camera=c1&event=e1");
    expect(pathFor("events")).toBe("/events");
    expect(pathFor("camera", { id: "a b" })).toBe("/camera/a%20b");
    expect(pathFor("settings", { section: "appearance" })).toBe("/settings/appearance");
    expect(pathFor("settings")).toBe("/settings");
  });

  it("?camera= starts the Camera filter on that camera; ?event= widens the range until it shows", () => {
    expect(V.initialFilters({ camera: "c1" })).toEqual({ ...F.NO_FILTERS, cameras: ["c1"] });
    expect(V.initialFilters({})).toEqual(F.NO_FILTERS);
    expect(F.rangeFor(NOW - HOUR, NOW, F.DEFAULT_RANGE)).toBe("3d");
    expect(F.rangeFor(F.startOfDay(NOW, 5), NOW, F.DEFAULT_RANGE)).toBe("14d");
    expect(F.rangeFor(F.startOfDay(NOW, 40), NOW, F.DEFAULT_RANGE)).toBe("14d");
    // The chosen event is selected while it is in the list.
    expect(V.shownSelection([{ id: "a" }, { id: "b" }], "b")).toBe("b");
    expect(V.shownSelection([{ id: "a" }, { id: "b" }], "gone")).toBe("a");
    expect(V.shownSelection([], "b")).toBeNull();
  });
});

describe("filters", () => {
  it("Range starts at local midnight: Today, and the 3 and 14 days that end today", () => {
    const midnight = new Date(NOW);
    midnight.setHours(0, 0, 0, 0);
    expect(F.rangeSince("today", NOW)).toBe(midnight.getTime());
    expect(new Date(F.rangeSince("3d", NOW)).getDate()).toBe(new Date(midnight.getTime() - 2 * 24 * HOUR + 3 * HOUR).getDate());
    expect(F.rangeSince("14d", NOW)).toBeLessThan(F.rangeSince("3d", NOW));
  });

  it("filter the demo's events by camera, type, range and search", async () => {
    const { events, cameras } = await demo();
    const driveway = cameras.find((c) => c.displayName === "Driveway") as CameraView;
    const one = filterEvents(events, F.toFilter({ ...F.NO_FILTERS, cameras: [driveway.id], range: "14d" }, NOW));
    expect(one.length).toBeGreaterThan(0);
    expect(one.every((e) => e.camera === driveway.id)).toBe(true);
    const person = filterEvents(events, F.toFilter({ ...F.NO_FILTERS, types: ["person"], range: "14d" }, NOW));
    expect(person.every((e) => e.type === "person")).toBe(true);
    const today = filterEvents(events, F.toFilter({ ...F.NO_FILTERS, range: "today" }, NOW));
    expect(today.every((e) => Date.parse(e.at) >= F.rangeSince("today", NOW))).toBe(true);
    expect(filterEvents(events, F.toFilter({ ...F.NO_FILTERS, search: "drive", range: "14d" }, NOW))).toEqual(one);
  });

  it("Type lists only the types the events have, in series order, with counts", () => {
    const opts = F.typeOptions([ev("1", NOW, { type: "sound" }), ev("2", NOW), ev("3", NOW)]);
    expect(opts).toEqual([
      { value: "motion", label: "Motion", count: 2 },
      { value: "sound", label: "Sound", count: 1 },
    ]);
    // A type already picked stays listed, so its chip can be undone from the list too.
    expect(F.typeOptions([ev("1", NOW)], ["pet"]).map((o) => o.value)).toEqual(["motion", "pet"]);
  });

  it("Camera lists cameras with event counts; set filters show as chips that remove themselves", () => {
    const cams = F.cameraOptions([{ id: "cam-a", displayName: "Driveway" }, { id: "cam-b", displayName: "Nursery" }], [ev("1", NOW), ev("2", NOW)]);
    expect(cams).toEqual([
      { value: "cam-a", label: "Driveway", count: 2 },
      { value: "cam-b", label: "Nursery", count: 0 },
    ]);
    let next = F.NO_FILTERS;
    const state = { ...F.NO_FILTERS, cameras: ["cam-a"], types: ["person" as const], range: "14d" as const };
    const chips = F.filterChips(state, { cameras: cams, types: F.typeOptions([ev("1", NOW, { type: "person" })]) }, (s) => (next = s));
    expect(chips.map((c) => c.text)).toEqual(["Camera: Driveway", "Type: Person", "Last 14 days"]);
    chips[0]?.onRemove();
    expect(next).toEqual({ ...state, cameras: [] });
    expect(F.filterChips(F.NO_FILTERS, { cameras: cams, types: [] }, () => {})).toEqual([]);
  });
});

describe("the list", () => {
  it("groups under Today, Yesterday and the date, newest first", () => {
    const today = F.startOfDay(NOW) + HOUR;
    const events = [ev("3", today), ev("2", F.startOfDay(NOW, 1) + HOUR), ev("1", F.startOfDay(NOW, 4) + HOUR)];
    const groups = L.groupByDay(events, NOW);
    expect(groups.map((g) => [g.label, g.events.map((e) => e.id)])).toEqual([
      ["Today", ["3"]],
      ["Yesterday", ["2"]],
      [L.dayLabel(F.startOfDay(NOW, 4) + HOUR, NOW), ["1"]],
    ]);
    expect(groups[2]?.label).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} \d{1,2}$/);
  });

  it("Up and Down move the selection and stop at the ends", () => {
    const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(L.stepSelection(list, "a", 1)).toBe("b");
    expect(L.stepSelection(list, "c", 1)).toBe("c");
    expect(L.stepSelection(list, "b", -1)).toBe("a");
    expect(L.stepSelection(list, "a", -1)).toBe("a");
    expect(L.stepSelection(list, null, 1)).toBe("a");
    expect(L.stepSelection([], "a", 1)).toBeNull();
    expect(V.arrowStep({ key: "ArrowDown", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(1);
    expect(V.arrowStep({ key: "ArrowUp", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(-1);
    expect(V.arrowStep({ key: "ArrowUp", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBeNull();
    expect(V.arrowStep({ key: "j", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBeNull();
  });

  it("rows carry the thumbnail ref core serves, the type dot, the selection and stable test hooks", () => {
    expect(L.mediaRef("demo-ev 1/x", "thumbnail")).toBe(eventMediaRef("demo-ev 1/x", "thumbnail"));
    expect(L.mediaRef("e1", "clip")).toBe(eventMediaRef("e1", "clip"));
    const out = html(createElement(L.EventList, { events: [ev("e2", NOW - HOUR, { type: "person", name: "Front door" }), ev("e1", NOW - 2 * HOUR)], selected: "e2", onSelect: () => {}, seen: iso(NOW), now: NOW }));
    expect(out).toContain('role="listbox" aria-label="Events"');
    expect(out.match(/data-testid="event-row"/g)).toHaveLength(2);
    expect(out).toContain('src="cam-media://event/e2/thumbnail"');
    expect(out).toMatch(/aria-selected="true"[^>]*aria-label="Front door, Person, /);
    expect(out).toContain(`background-color:${EVENT_TYPE_COLOR.person}`);
    expect(out).not.toContain("https://");
  });
});

describe("unseen and marking seen", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    resetSeenMemory();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("dots the events newer than the last visit; opening Events marks them seen but keeps this visit's dots", () => {
    const events = [ev("new", NOW - 60_000), ev("old", NOW - 3 * HOUR)];
    lastSeen(NOW - HOUR);
    // What EventsView does: keep last seen as it was on open, then mark everything seen.
    const seenAtOpen = lastSeen();
    markSeen(NOW);
    expect(JSON.parse(store.get(SEEN_STORAGE_KEY) ?? "{}")).toEqual({ lastSeen: iso(NOW) });
    expect(unseenCount(events, lastSeen())).toBe(0);
    const out = html(createElement(L.EventList, { events, selected: null, onSelect: () => {}, seen: seenAtOpen, now: NOW }));
    expect(out.match(/data-unseen/g)).toHaveLength(1);
    expect(out.indexOf("data-unseen")).toBeLessThan(out.indexOf('data-event-id="old"'));
  });

  it("the view marks seen on open and on each load, and dots from its first read", async () => {
    const src = await readFile(path.join(import.meta.dirname, "EventsView.tsx"), "utf8");
    expect(src).toMatch(/useState\(\(\) => lastSeen\(\)\)/);
    expect(src).toMatch(/useEffect\(\(\) => \{\s*markSeen\(\);\s*\}, \[got\.data\]\)/);
  });
});

describe("the hero", () => {
  it("counts today and the last 14 days, names the busiest camera, and charts each type per hour", () => {
    // Placed from the start of NOW's hour bucket, so the counts hold at any minute (NOW - 1 min splits at xx:00).
    const hourStart = Math.floor(NOW / HOUR) * HOUR;
    const events = [ev("3", hourStart, { type: "person", camera: "cam-b", name: "Front door" }), ev("2", hourStart - 2 * HOUR + 60_000), ev("1", hourStart - 2 * HOUR), ev("0", F.startOfDay(NOW, 20))];
    const s = H.heroSummary(events, NOW);
    const sameDay = events.filter((e) => Date.parse(e.at) >= F.startOfDay(NOW)).length;
    expect(s.today).toBe(sameDay);
    expect(s.fortnight).toBe(3);
    expect(s.busiest).toBe(sameDay === 1 ? "Front door" : "Driveway");
    // Two cameras named alike are counted apart.
    const twins = [ev("a", NOW, { camera: "c1", name: "Porch" }), ev("b", NOW, { camera: "c2", name: "Porch" }), ev("c", NOW, { camera: "c3", name: "Yard" }), ev("d", NOW, { camera: "c3", name: "Yard" })];
    expect(H.heroSummary(twins, NOW).busiest).toBe("Yard");
    expect(H.heroSummary([], NOW)).toMatchObject({ today: 0, busiest: null, status: "No events today" });
    const chart = H.hourlySeries(events, NOW);
    expect(chart.series.map((x) => x.id)).toEqual(["motion", "person"]);
    expect(chart.series[0]?.values).toHaveLength(24);
    expect(chart.series[0]?.values[21]).toBe(2);
    expect(chart.series[1]?.values[23]).toBe(1);
    expect(chart.labels[23]).toBe("Now");
    expect(chart.series[1]?.color).toBe(EVENT_TYPE_COLOR.person);
  });

  it("reads the demo as the mockup does: N events today, most on a camera", async () => {
    const { events } = await demo();
    const s = H.heroSummary(events, NOW);
    expect(s.status).toMatch(/^(\d+ events? today, most on .+|No events today)$/);
    expect(s.fortnight).toBeGreaterThan(20);
  });
});

describe("the player", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "cam-ui-M5.6-events-"));
    bridge.toasts = [];
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("plays the clip muted from cam-media, with time, length, camera and both buttons", () => {
    const out = html(createElement(P.EventPlayer, { event: ev("e1", NOW - HOUR, { durationSec: 12 }), model: "Wyze Cam v4", clips: true, now: NOW }));
    expect(out).toMatch(/<video[^>]*src="cam-media:\/\/event\/e1\/clip"/);
    expect(out).toMatch(/<video[^>]*autoplay=""[^>]*muted=""[^>]*controls=""/i);
    expect(out).toContain('aria-label="Event clip" data-testid="event-player"');
    expect(out).toContain("Driveway · Wyze Cam v4");
    expect(out).toContain("12s");
    expect(out).toContain("Save clip");
    expect(out).toMatch(/href="#\/camera\/cam-a"[^>]*>.*Open camera/);
    // No clip: the thumbnail, and no Save clip.
    const none = html(createElement(P.EventPlayer, { event: ev("e2", NOW, { hasClip: false }), model: null, clips: true, now: NOW }));
    expect(none).not.toContain("<video");
    expect(none).toContain("No clip");
    expect(none).not.toContain("Save clip");
  });

  it("Save clip writes the MP4 to the snapshot folder and says where", async () => {
    const engine = demoEngine({ backend: createDemoBackend({ clipsDir: CLIPS }), settings: { snapshotDir: dir } });
    bridge.engine = engine;
    const event = (await runOk<EventView[]>("event.list", { limit: 1000 }, engine)).find((e) => e.hasClip) as EventView;
    const res = await P.saveClip(event);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(path.dirname(res.result.path)).toBe(dir);
    expect(res.result.path.endsWith(".mp4")).toBe(true);
    expect((await readFile(res.result.path)).byteLength).toBe(res.result.bytes);
    expect(bridge.toasts).toEqual([{ kind: "success", title: "Saved clip", detail: res.result.path }]);
    // A failure says why.
    await P.saveClip({ id: "no-such-event" });
    expect(bridge.toasts[1]).toMatchObject({ kind: "error", title: "Couldn't save the clip" });
  });
});

describe("empty states", () => {
  it("say there are no events yet, or that nothing matches with a way to clear", () => {
    expect(html(createElement(V.EmptyList, { anyEvents: false, loading: false, onClear: () => {} }))).toContain("No events yet.");
    const filtered = html(createElement(V.EmptyList, { anyEvents: true, loading: false, onClear: () => {} }));
    expect(filtered).toContain("No events match these filters.");
    expect(filtered).toContain("Clear filters");
    expect(V.FOOTNOTE).toBe("Clips come from Wyze. How many and how long depends on your Wyze plan.");
  });
});
