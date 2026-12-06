/**
 * Events' filter bar (docs/ux/pages/events.md#filter-bar): search (camera
 * name or event type), Camera (multi), Type (multi; only the types the
 * events have) and Range (Today, Last 3 days, Last 14 days). Set filters
 * show as removable chips. The filter itself is lib/events.ts's
 * `filterEvents`; this file turns the bar's state into one.
 */
import { CalendarDays, Cctv, Tag } from "lucide-react";
import { useRef } from "react";

import {
  FilterBar,
  FilterBarEnd,
  type FilterChip,
  FilterDropdown,
  FilterMultiDropdown,
  type FilterOption,
  FilterSearch,
  multiSummary,
  useSlashFocus,
} from "~/components/ui/filter-bar";
import { EVENT_TYPE_LABEL, EVENT_TYPE_ORDER } from "~/lib/chartColors";
import type { EventFilter } from "~/lib/events";
import type { CameraId, EventType, EventView } from "../../../../core/model";

export type EventRange = "today" | "3d" | "14d";

export const RANGES: ReadonlyArray<{ value: EventRange; label: string; days: number }> = [
  { value: "today", label: "Today", days: 0 },
  { value: "3d", label: "Last 3 days", days: 2 },
  { value: "14d", label: "Last 14 days", days: 13 },
];

export const DEFAULT_RANGE: EventRange = "3d";

export type EventFiltersState = { search: string; cameras: CameraId[]; types: EventType[]; range: EventRange };

export const NO_FILTERS: EventFiltersState = { search: "", cameras: [], types: [], range: DEFAULT_RANGE };

/** Local midnight `days` days before `now`'s day. */
export function startOfDay(now: number, daysBack = 0): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysBack);
  return d.getTime();
}

/** When a range starts: Today is since midnight; Last 3 days is today and the two days before. */
export const rangeSince = (range: EventRange, now: number): number => startOfDay(now, RANGES.find((r) => r.value === range)?.days ?? 0);

/** The smallest range that holds an event at `at` (a `?event=` link to an older one), else the widest. */
export function rangeFor(at: number, now: number, atLeast: EventRange = "today"): EventRange {
  const from = RANGES.findIndex((r) => r.value === atLeast);
  return (RANGES.slice(from).find((r) => at >= rangeSince(r.value, now)) ?? (RANGES[RANGES.length - 1] as (typeof RANGES)[number])).value;
}

/** The bar's state as lib/events.ts's filter. */
export const toFilter = (s: EventFiltersState, now: number): EventFilter => ({ cameras: s.cameras, types: s.types, search: s.search, since: rangeSince(s.range, now) });

/** The Type options: only the types the events have (and any already picked), in series order, with counts. */
export function typeOptions(events: ReadonlyArray<EventView>, picked: ReadonlyArray<EventType> = []): FilterOption[] {
  const counts = new Map<EventType, number>();
  for (const e of events) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  return EVENT_TYPE_ORDER.filter((t) => counts.has(t) || picked.includes(t)).map((t) => ({ value: t, label: EVENT_TYPE_LABEL[t], count: counts.get(t) ?? 0 }));
}

/** The Camera options: every camera that has events, in wall order, with how many events each has. */
export function cameraOptions(cameras: ReadonlyArray<{ id: CameraId; displayName: string }>, events: ReadonlyArray<EventView>): FilterOption[] {
  const counts = new Map<CameraId, number>();
  for (const e of events) counts.set(e.camera, (counts.get(e.camera) ?? 0) + 1);
  return cameras.map((c) => ({ value: c.id, label: c.displayName, count: counts.get(c.id) ?? 0 }));
}

/** The removable chips for the set filters (search has its own field, so no chip). */
export function filterChips(s: EventFiltersState, options: { cameras: FilterOption[]; types: FilterOption[] }, set: (next: EventFiltersState) => void): FilterChip[] {
  const chips: FilterChip[] = [];
  if (s.cameras.length) chips.push({ key: "camera", text: `Camera: ${multiSummary(s.cameras, options.cameras, "", "cameras")}`, onRemove: () => set({ ...s, cameras: [] }) });
  if (s.types.length) chips.push({ key: "type", text: `Type: ${multiSummary(s.types, options.types, "", "types")}`, onRemove: () => set({ ...s, types: [] }) });
  if (s.range !== DEFAULT_RANGE) chips.push({ key: "range", text: RANGES.find((r) => r.value === s.range)?.label ?? s.range, onRemove: () => set({ ...s, range: DEFAULT_RANGE }) });
  return chips;
}

export function EventFilters({
  value,
  onChange,
  cameras,
  types,
}: {
  value: EventFiltersState;
  onChange: (next: EventFiltersState) => void;
  cameras: FilterOption[];
  types: FilterOption[];
}) {
  const search = useRef<HTMLInputElement>(null);
  useSlashFocus(search);
  return (
    <FilterBar chips={filterChips(value, { cameras, types }, onChange)} onClearAll={() => onChange({ ...NO_FILTERS })}>
      <FilterSearch inputRef={search} value={value.search} onValueChange={(text) => onChange({ ...value, search: text })} placeholder="Search events" aria-label="Search events" />
      <FilterMultiDropdown label="Camera" icon={Cctv} values={value.cameras} options={cameras} onChange={(v) => onChange({ ...value, cameras: v })} anyLabel="All cameras" plural="cameras" />
      <FilterMultiDropdown label="Type" icon={Tag} values={value.types} options={types} onChange={(v) => onChange({ ...value, types: v as EventType[] })} anyLabel="All types" plural="types" />
      <FilterBarEnd>
        <FilterDropdown
          label="Range"
          icon={CalendarDays}
          value={value.range}
          options={RANGES.map((r) => ({ value: r.value, label: r.label }))}
          onChange={(v) => onChange({ ...value, range: (v as EventRange | null) ?? DEFAULT_RANGE })}
        />
      </FilterBarEnd>
    </FilterBar>
  );
}
