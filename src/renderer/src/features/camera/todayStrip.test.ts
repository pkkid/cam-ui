/**
 * The Camera view's today strip (M5.7) over the demo backend: placement on
 * the 24 hour track, a busy hour (ticks for all, thumbnails that never
 * overlap), the click target and the hidden case. Components render to
 * static markup in node; data comes from `engine.execute` on demo.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { demoEngine, runOk } from "../../../../core/commands/testkit";
import { createDemoBackend, DEMO_IDS } from "../../../../core/demo";
import type { CameraView, EventView } from "../../../../core/model";

// The router reads the window when it loads (a bare one stands in) and pulls in the topbar. Queries come from the test.
const q = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { location: { hash: "#/" }, history: { replaceState: () => {} }, addEventListener: () => {} };
  return { data: undefined as EventView[] | undefined, asked: [] as Array<{ id: string; enabled: unknown }> };
});
vi.mock("~/features/shell/TopBar", () => ({ useTopBarUpdated: () => {}, useTopBarPollEvery: () => {} }));
vi.mock("~/app/useCommand", () => ({
  useQuery: (id: string, _p: unknown, o: { enabled?: boolean } = {}) => {
    q.asked.push({ id, enabled: o.enabled });
    return { data: o.enabled === false ? undefined : q.data, error: null, loading: false, fetchedAt: null, fading: false, refetch: async () => ({}) };
  },
}));

const S = await import("./TodayStrip");
type PlacedThumb = import("./TodayStrip").PlacedThumb;
const { EVENT_TYPE_COLOR } = await import("~/lib/chartColors");

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const HOUR = 3_600_000;
/** 4:42 PM local on an ordinary 24 hour day (no clock change), so every hour from midnight is in the past. */
const NOW = new Date(2026, 5, 15, 16, 42).getTime();
const MIDNIGHT = new Date(NOW).setHours(0, 0, 0, 0);
const iso = (t: number) => new Date(t).toISOString();
const ev = (id: string, at: number, extra: Partial<EventView> = {}): EventView => ({ id, camera: "cam-a", at: iso(at), type: "motion", durationSec: 12, hasClip: true, name: "Driveway", ...extra });

async function demo(): Promise<{ events: EventView[]; cameras: CameraView[] }> {
  const clock = () => NOW;
  const engine = demoEngine({ backend: createDemoBackend({ clock }), clock });
  return { events: await runOk<EventView[]>("event.list", { limit: 1000 }, engine), cameras: await runOk<CameraView[]>("camera.list", undefined, engine) };
}

const lefts = (markup: string, slot: string): number[] =>
  [...markup.matchAll(new RegExp(`data-slot="${slot}"[^>]*style="left:([\\d.]+)(px|%)`, "g"))].map((m) => Number(m[1]));

describe("placement on the track", () => {
  it("runs local midnight to midnight, and places an event by its time of day", () => {
    const day = S.dayBounds(NOW);
    expect(day.start).toBe(MIDNIGHT);
    expect(S.trackPos(MIDNIGHT, day)).toBe(0);
    expect(S.trackPos(MIDNIGHT + 6 * HOUR, day)).toBeCloseTo(0.25, 1);
    expect(S.trackPos(MIDNIGHT + 12 * HOUR, day)).toBeCloseTo(0.5, 1);
    expect(S.trackPos(MIDNIGHT - HOUR, day)).toBe(0);
  });

  it("on demo, shows the camera's events since midnight, up to now: a tick each in its type's colour, and the now marker", async () => {
    const { events } = await demo();
    const today = S.todayEvents(events, DEMO_IDS.driveway, NOW);
    expect(today.length).toBeGreaterThan(0);
    for (const e of today) {
      expect(e.camera).toBe(DEMO_IDS.driveway);
      expect(Date.parse(e.at)).toBeGreaterThanOrEqual(MIDNIGHT);
      expect(Date.parse(e.at)).toBeLessThanOrEqual(NOW + 5_000);
    }
    // Yesterday's and other cameras' events are left out.
    expect(events.length).toBeGreaterThan(today.length);

    const markup = html(createElement(S.TodayTrack, { events: today, now: NOW, width: 800 }));
    const ticks = lefts(markup, "today-tick");
    expect(ticks).toHaveLength(today.length);
    today.forEach((e, i) => expect(ticks[i]).toBeCloseTo(S.trackPos(Date.parse(e.at), S.dayBounds(NOW)) * 100, 5));
    for (const type of new Set(today.map((e) => e.type))) expect(markup).toContain(`background-color:${EVENT_TYPE_COLOR[type]}`);
    const [now] = lefts(markup, "today-now");
    expect(now).toBeCloseTo(((16 * 60 + 42) / (24 * 60)) * 100, 0);
    expect(markup).toContain("12 AM");
    expect(markup).toContain("Today");
  });

  it("names the count and the busiest hour", () => {
    expect(S.todaySummary([])).toBe("No events yet today");
    expect(S.todaySummary([ev("a", MIDNIGHT + 3 * HOUR)])).toBe("1 event");
    expect(S.todaySummary([ev("a", MIDNIGHT + 3 * HOUR), ev("b", MIDNIGHT + 9 * HOUR)])).toBe("2 events");
    const busy = [ev("a", MIDNIGHT + 3 * HOUR), ev("b", MIDNIGHT + 14 * HOUR + 60_000), ev("c", MIDNIGHT + 14 * HOUR + 120_000)];
    expect(S.todaySummary(busy)).toBe("3 events · most around 2 PM");
  });
});

describe("a busy hour", () => {
  // Twelve events five minutes apart from 2 PM, and one at 6 AM.
  const busy = [...Array.from({ length: 12 }, (_, i) => ev(`b${i}`, MIDNIGHT + 14 * HOUR + i * 5 * 60_000, { type: i % 3 === 0 ? "person" : "motion" })), ev("early", MIDNIGHT + 6 * HOUR)];

  it("keeps a tick for every event but thumbnails that never overlap, the newest of the hour first", () => {
    const thumbs = S.placeThumbs(busy, S.dayBounds(NOW), 800);
    // 800px wide, one hour is ~33px: the busy hour has room for one 80px thumbnail; 6 AM gets its own.
    expect(thumbs.map((t) => t.event.id)).toEqual(["early", "b11"]);
    for (let i = 1; i < thumbs.length; i++) expect((thumbs[i] as PlacedThumb).left - (thumbs[i - 1] as PlacedThumb).left).toBeGreaterThanOrEqual(S.THUMB_W + S.THUMB_GAP);

    const markup = html(createElement(S.TodayTrack, { events: busy, now: NOW, width: 800 }));
    expect(lefts(markup, "today-tick")).toHaveLength(13);
    expect(lefts(markup, "today-thumb")).toHaveLength(2);
  });

  it("fits more thumbnails on a wider track, still apart, and keeps them inside it", () => {
    const wide = S.placeThumbs(busy, S.dayBounds(NOW), 4000);
    expect(wide.length).toBeGreaterThan(2);
    for (let i = 1; i < wide.length; i++) expect((wide[i] as PlacedThumb).left - (wide[i - 1] as PlacedThumb).left).toBeGreaterThanOrEqual(S.THUMB_W + S.THUMB_GAP);
    const edge = S.placeThumbs([ev("late", MIDNIGHT + 24 * HOUR - 60_000), ev("first", MIDNIGHT + 60_000)], { start: MIDNIGHT, end: MIDNIGHT + 24 * HOUR }, 800);
    expect(edge.map((t) => t.left)).toEqual([0, 800 - S.THUMB_W]);
  });
});

describe("the click target", () => {
  it("links each tick and thumbnail to the event on Events, filtered to its camera, with the type and time on hover", async () => {
    const { events } = await demo();
    const today = S.todayEvents(events, DEMO_IDS.driveway, NOW);
    const e = today[0] as EventView;
    expect(S.eventPath(e)).toBe(`/events?camera=${encodeURIComponent(e.camera)}&event=${encodeURIComponent(e.id)}`.replace(/%20/g, "+"));
    const markup = html(createElement(S.TodayTrack, { events: [e], now: NOW, width: 800 }));
    const href = `href="#${S.eventPath(e).replace(/&/g, "&amp;")}"`;
    // The tick and its thumbnail.
    expect(markup.split(href)).toHaveLength(3);
    expect(S.eventTitle(e)).toMatch(/^(Motion|Sound|Person|Vehicle|Pet|Package|Other) at \d{1,2}:\d{2}\s?[AP]M$/);
    expect(markup).toContain(`title="${S.eventTitle(e)}"`);
    expect(markup).toContain(`src="cam-media://event/${encodeURIComponent(e.id)}/thumbnail"`);
  });
});

describe("the hidden case", () => {
  it("renders nothing, and reads no events, for a camera without events (the demo's shed)", async () => {
    const { events, cameras } = await demo();
    q.data = events;
    const shed = cameras.find((c) => c.id === DEMO_IDS.shed) as CameraView;
    expect(shed.capabilities).not.toContain("events");
    q.asked = [];
    expect(html(createElement(S.TodayStrip, { camera: shed, now: NOW }))).toBe("");
    expect(q.asked).toEqual([{ id: "event.list", enabled: false }]);

    const driveway = cameras.find((c) => c.id === DEMO_IDS.driveway) as CameraView;
    const shown = html(createElement(S.TodayStrip, { camera: driveway, now: NOW }));
    expect(shown).toContain('data-slot="today-strip"');
    expect(shown).toContain('aria-label="Today&#x27;s events"');
  });
});
