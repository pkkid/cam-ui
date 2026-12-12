/**
 * Events' list (docs/ux/pages/events.md#list-and-player): rows under day
 * headers ("Today", "Yesterday", "Tue Dec 1"), each with a 112 x 63
 * thumbnail from `cam-media://`, the camera, the type with its series dot,
 * the time (exact time in the tooltip) and a dot when the event is newer
 * than the last visit. A listbox: the selected row is `aria-selected`, and
 * `Up` and `Down` (EventsView) move the selection.
 *
 * Test hooks (M5.11's e2e): the list is `role="listbox"` named "Events",
 * each row `role="option"` with `data-testid="event-row"` and
 * `data-event-id`, named "<camera>, <type>, <time>".
 */
import { useEffect, useRef, useState } from "react";

import { EVENT_TYPE_COLOR, EVENT_TYPE_LABEL } from "~/lib/chartColors";
import { isUnseen } from "~/lib/events";
import { cn } from "~/lib/utils";
import type { EventId, EventMediaKind, EventView, Iso } from "../../../../core/model";
import { startOfDay } from "./EventFilters";

/**
 * The `cam-media://` ref the host serves an event's thumbnail or clip on.
 * The same string as core's `eventMediaRef` (commands/event.ts, which pulls
 * in Node), kept equal by a test.
 */
export const mediaRef = (id: EventId, kind: EventMediaKind): string => `cam-media://event/${encodeURIComponent(id)}/${kind}`;

export type DayGroup = { key: string; label: string; events: EventView[] };

/** "Today", "Yesterday", else "Tue Dec 1". */
export function dayLabel(at: number, now: number): string {
  const day = startOfDay(at);
  if (day === startOfDay(now)) return "Today";
  if (day === startOfDay(now, 1)) return "Yesterday";
  return new Date(at).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }).replace(",", "");
}

/** Events (newest first) grouped under their local day, in order. */
export function groupByDay(events: ReadonlyArray<EventView>, now: number): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const e of events) {
    const t = Date.parse(e.at);
    const key = String(startOfDay(t));
    const last = groups[groups.length - 1];
    if (last?.key === key) last.events.push(e);
    else groups.push({ key, label: dayLabel(t, now), events: [e] });
  }
  return groups;
}

/** The event a step of `Up` (-1) or `Down` (1) selects: the first when nothing is selected, and it stops at either end. */
export function stepSelection(events: ReadonlyArray<Pick<EventView, "id">>, selected: EventId | null, step: -1 | 1): EventId | null {
  if (events.length === 0) return null;
  const at = selected === null ? -1 : events.findIndex((e) => e.id === selected);
  if (at === -1) return (events[0] as Pick<EventView, "id">).id;
  return (events[Math.min(events.length - 1, Math.max(0, at + step))] as Pick<EventView, "id">).id;
}

/** "4:31 PM". */
export const clockTime = (at: number): string => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** "Today, 4:31:12 PM" or "Tue Dec 1, 4:31:12 PM", for tooltips and the player. */
export const exactTime = (at: number, now: number): string => `${dayLabel(at, now)}, ${new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;

/** The row's accessible name. */
export const rowName = (e: EventView): string => `${e.name}, ${EVENT_TYPE_LABEL[e.type]}, ${clockTime(Date.parse(e.at))}`;

export function TypeDot({ type, className }: { type: EventView["type"]; className?: string }) {
  return <span aria-hidden className={cn("size-2 shrink-0 rounded-full", className)} style={{ backgroundColor: EVENT_TYPE_COLOR[type] }} />;
}

export function EventImage({ id, large = false }: { id: string; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return (
    <div className="grid size-full place-items-center bg-muted text-2xs text-muted-foreground">
      {large ? <button className="cursor-pointer underline" onClick={() => setFailed(false)}>Retry image</button> : "No preview"}
    </div>
  );
  return <img src={mediaRef(id, "thumbnail")} alt={large ? "Event thumbnail" : ""} loading={large ? "eager" : "lazy"} draggable={false}
    onError={() => setFailed(true)} className={cn("size-full", large ? "object-contain" : "object-cover")} />;
}

export function EventList({
  events,
  selected,
  onSelect,
  seen,
  now,
}: {
  events: ReadonlyArray<EventView>;
  selected: EventId | null;
  onSelect: (id: EventId) => void;
  /** Last seen when Events opened: newer events get the unseen dot. */
  seen: Iso;
  now: number;
}) {
  const list = useRef<HTMLDivElement>(null);
  // Keep the selected row in view as Up and Down move it, and focus on it when focus is in the list.
  useEffect(() => {
    if (!selected) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(selected)}"]`);
    row?.scrollIntoView({ block: "nearest" });
    if (row && list.current?.contains(document.activeElement)) row.focus({ preventScroll: true });
  }, [selected]);

  return (
    <div ref={list} role="listbox" aria-label="Events" className="overflow-hidden rounded-xl border bg-card">
      {groupByDay(events, now).map((group, gi) => (
        <div key={group.key} role="group" aria-label={group.label} className={cn(gi > 0 && "border-border/50 border-t")}>
          <div className="px-3.5 pt-2.5 pb-1.5 font-medium text-2xs text-muted-foreground uppercase tracking-wide">{group.label}</div>
          {group.events.map((e, i) => {
            const at = Date.parse(e.at);
            const on = e.id === selected;
            return (
              <div
                key={e.id}
                role="option"
                tabIndex={on ? 0 : -1}
                aria-selected={on}
                aria-label={rowName(e)}
                data-testid="event-row"
                data-event-id={e.id}
                onClick={() => onSelect(e.id)}
                className={cn("flex cursor-pointer items-center gap-3.5 px-3.5 py-2 outline-none", i > 0 && "border-border/50 border-t", on ? "bg-accent" : "hover:bg-accent/50")}
              >
                <div className="h-[63px] w-28 shrink-0 overflow-hidden rounded-md bg-muted shadow-[0_0_0_1px_var(--color-border)]">
                  <EventImage id={e.id} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-sm">{e.name}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-muted-foreground text-xs">
                    <TypeDot type={e.type} />
                    {EVENT_TYPE_LABEL[e.type]}
                  </div>
                </div>
                <div className="ms-auto flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs tabular-nums" title={exactTime(at, now)}>
                  {isUnseen(e, seen) && <span data-unseen title="New" className="size-1.5 rounded-full bg-info" />}
                  {clockTime(at)}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
