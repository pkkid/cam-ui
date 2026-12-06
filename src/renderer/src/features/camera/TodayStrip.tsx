/**
 * The Camera view's today strip (docs/ux/pages/camera.md, Video; mockup
 * 02-camera): under the control bar, today's events for the camera on a 24
 * hour track from local midnight to midnight, with a marker at now. Every
 * event is a tick in its type's series colour; as many as fit also get a
 * small thumbnail above the track (`cam-media://`), the newest first, so a
 * busy hour shows ticks rather than a pile of pictures. Hover shows the type
 * and time (`title`); a click opens the event on Events
 * (`#/events?camera=<id>&event=<id>`).
 *
 * Reads the shared `event.list` query (`useEvents`, lib/events.ts). Hidden
 * for a camera without the `events` capability.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { Link, pathFor } from "~/app/router";
import { EVENT_TYPE_COLOR, EVENT_TYPE_LABEL } from "~/lib/chartColors";
import { filterEvents, useEvents } from "~/lib/events";
import { cn } from "~/lib/utils";
import type { CameraView, EventView } from "../../../../core/model";
import { clockTime, mediaRef } from "~/features/events/EventList";
import { startOfDay } from "~/features/events/EventFilters";

/** A thumbnail's width on the track, px (16:9, 45px tall). */
export const THUMB_W = 80;
/** The least space between two thumbnails, px. */
export const THUMB_GAP = 6;
/** The strip's height, with the space above it: the Camera view leaves this under the video. */
export const STRIP_SPACE = 136;
/** The width assumed before the track is measured. */
const DEFAULT_WIDTH = 800;

/** Local midnight today and tomorrow (23 or 25 hours apart on a clock change). */
export function dayBounds(now: number): { start: number; end: number } {
  return { start: startOfDay(now), end: startOfDay(now, -1) };
}

/** Where `at` sits on the track, 0 (midnight) to 1 (the next midnight). */
export function trackPos(at: number, day: { start: number; end: number }): number {
  return Math.min(1, Math.max(0, (at - day.start) / (day.end - day.start)));
}

/** The camera's events since local midnight, up to now, newest first. */
export function todayEvents(events: readonly EventView[], camera: CameraView["id"], now: number): EventView[] {
  return filterEvents(events, { cameras: [camera], since: startOfDay(now) }).filter((e) => Date.parse(e.at) <= now + 5_000);
}

export type PlacedThumb = { event: EventView; /** Centre on the track, px. */ x: number; /** Left edge, px, kept inside the track. */ left: number };

/**
 * Which events get a thumbnail on a track `width` px wide: the newest first,
 * each kept only when it clears every one already placed by `THUMB_W +
 * THUMB_GAP`, so thumbnails never overlap. Answers them in time order.
 */
export function placeThumbs(events: readonly EventView[], day: { start: number; end: number }, width: number): PlacedThumb[] {
  const placed: PlacedThumb[] = [];
  const newest = [...events].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const maxLeft = Math.max(0, width - THUMB_W);
  for (const event of newest) {
    const x = trackPos(Date.parse(event.at), day) * width;
    const left = Math.min(maxLeft, Math.max(0, x - THUMB_W / 2));
    if (placed.every((p) => Math.abs(p.left - left) >= THUMB_W + THUMB_GAP)) placed.push({ event, x, left });
  }
  return placed.sort((a, b) => a.left - b.left);
}

/** "7 events · most around 2 PM", "1 event", "No events yet today". */
export function todaySummary(events: readonly EventView[]): string {
  if (events.length === 0) return "No events yet today";
  const count = `${events.length} ${events.length === 1 ? "event" : "events"}`;
  const byHour = new Map<number, number>();
  for (const e of events) {
    const h = new Date(Date.parse(e.at)).getHours();
    byHour.set(h, (byHour.get(h) ?? 0) + 1);
  }
  // The busiest hour (the earliest on a tie), named only when it holds more than one event.
  let busiest = -1;
  let most = 1;
  for (let h = 0; h < 24; h++) {
    const n = byHour.get(h) ?? 0;
    if (n > most) [busiest, most] = [h, n];
  }
  if (busiest === -1) return count;
  const label = new Date(2000, 0, 1, busiest).toLocaleTimeString("en-US", { hour: "numeric" });
  return `${count} · most around ${label}`;
}

/** The hover text: "Motion at 4:31 PM". */
export const eventTitle = (e: EventView): string => `${EVENT_TYPE_LABEL[e.type]} at ${clockTime(Date.parse(e.at))}`;

/** Where a click goes: the event on Events, filtered to its camera. */
export const eventPath = (e: EventView): string => pathFor("events", { camera: e.camera, event: e.id });

const HOURS = ["12 AM", "6 AM", "12 PM", "6 PM", "12 AM"];

/** The track itself, pure so it renders in tests. */
export function TodayTrack({ events, now, width }: { events: readonly EventView[]; now: number; width: number }) {
  const day = dayBounds(now);
  const thumbs = placeThumbs(events, day, width);
  const pct = (at: number) => `${trackPos(at, day) * 100}%`;
  return (
    <>
      <div className="flex items-center justify-between">
        <span className="font-medium text-sm">Today</span>
        <span className="text-muted-foreground text-xs">{todaySummary(events)}</span>
      </div>
      <div data-slot="today-track" className="relative h-24">
        <div className="absolute inset-x-0 top-[58px] h-0.5 rounded-full bg-border" />
        {thumbs.map(({ event, left }) => (
          <Link
            key={`thumb-${event.id}`}
            to={eventPath(event)}
            title={eventTitle(event)}
            aria-label={`${eventTitle(event)}, open on Events`}
            data-slot="today-thumb"
            data-event-id={event.id}
            className="absolute top-0 h-[45px] w-20 overflow-hidden rounded-md bg-muted shadow-[0_0_0_1px_var(--color-border)] outline-none hover:shadow-[0_0_0_1px_var(--color-foreground)] focus-visible:ring-2 focus-visible:ring-ring"
            style={{ left }}
          >
            <img src={mediaRef(event.id, "thumbnail")} alt="" loading="lazy" draggable={false} className="size-full object-cover" />
          </Link>
        ))}
        {events.map((event) => (
          <Link
            key={`tick-${event.id}`}
            to={eventPath(event)}
            title={eventTitle(event)}
            aria-label={`${eventTitle(event)}, open on Events`}
            data-slot="today-tick"
            data-event-id={event.id}
            // A 10px target around the 2px tick, so it can be hovered and clicked.
            className="group absolute top-[50px] flex h-[18px] w-2.5 -translate-x-1/2 justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
            style={{ left: pct(Date.parse(event.at)) }}
          >
            <span className="mt-0.5 h-3.5 w-0.5 rounded-[1px] group-hover:w-1" style={{ backgroundColor: EVENT_TYPE_COLOR[event.type] }} />
          </Link>
        ))}
        <span aria-hidden data-slot="today-now" className="pointer-events-none absolute top-[46px] h-[26px] w-0.5 -translate-x-1/2 rounded-[1px] bg-foreground" style={{ left: pct(now) }} />
        <div aria-hidden className="absolute inset-x-0 top-[72px] flex justify-between text-[10px] text-muted-foreground">
          {HOURS.map((h, i) => (
            <span key={i}>{h}</span>
          ))}
        </div>
      </div>
    </>
  );
}

/** The strip: hidden without the `events` capability. */
export function TodayStrip({ camera, now, className, style }: { camera: CameraView; now: number; className?: string; style?: React.CSSProperties }) {
  const has = camera.capabilities.includes("events");
  const { data } = useEvents("elsewhere", { enabled: has });
  const events = useMemo(() => todayEvents(data ?? [], camera.id, now), [data, camera.id, now]);
  const track = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const sync = () => setWidth(el.clientWidth || DEFAULT_WIDTH);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [has]);
  if (!has) return null;
  return (
    <section ref={track} data-slot="today-strip" aria-label="Today's events" className={cn("flex flex-col gap-2", className)} style={style}>
      <TodayTrack events={events} now={now} width={width} />
    </section>
  );
}
