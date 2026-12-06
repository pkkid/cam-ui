/**
 * The renderer's one events hook and the "last seen" view state.
 *
 * - `useEvents(where)` reads `event.list` with one shared set of params, so
 *   Events, the today strip, the wall tiles and the topbar count share a
 *   single query: polled every 30 s while Events is open and every 60 s
 *   elsewhere (readers share one timer at the shortest interval asked for).
 *   Filters (camera, type, range) are applied here, in the renderer.
 * - "Last seen" is per computer (localStorage `cam-ui:events-seen:v1`),
 *   never a command: events newer than it are unseen (the dot on Events, the
 *   topbar count), and opening Events marks everything seen. The first read
 *   on a new computer starts it at now, so old events do not all show unseen.
 *
 * See docs/ux/pages/events.md (List and player) and ux/pages/wall.md (Tile).
 */
import { useCallback, useSyncExternalStore } from "react";

import type { CameraId, EventType, EventView, Iso } from "../../../core/model";
import { POLL } from "../../../core/poll";
import { type QueryState, useQuery } from "~/app/useCommand";

/** Where the reader is: Events polls faster than the rest of the app. */
export type EventsWhere = "events" | "elsewhere";

/** Seconds between polls: 30 on Events (POLL.events), 60 elsewhere. */
export const EVENTS_POLL_SEC: Record<EventsWhere, number> = { events: POLL.events, elsewhere: 60 };

/** The one set of `event.list` params every reader uses, so they share one query. */
export const EVENT_LIST_PARAMS = Object.freeze({ limit: 1000 });

/** `event.list` for the whole app, polled for where the reader is. */
export function useEvents(where: EventsWhere, options: { enabled?: boolean } = {}): QueryState<EventView[]> {
  return useQuery<EventView[]>("event.list", EVENT_LIST_PARAMS, { poll: EVENTS_POLL_SEC[where], enabled: options.enabled });
}

// ---------------------------------------------------------------------------
// Filters and summaries (pure, for Events, the today strip and the wall)

export type EventFilter = {
  cameras?: readonly CameraId[];
  types?: readonly EventType[];
  /** Epoch ms; only events at or after it. */
  since?: number;
  /** Case-insensitive match on the camera's display name or the event type. */
  search?: string;
};

/** The events that pass a filter, in the order given (newest first from `event.list`). */
export function filterEvents(events: readonly EventView[], f: EventFilter): EventView[] {
  const cameras = f.cameras?.length ? new Set(f.cameras) : null;
  const types = f.types?.length ? new Set(f.types) : null;
  const q = f.search?.trim().toLowerCase() ?? "";
  return events.filter(
    (e) =>
      (!cameras || cameras.has(e.camera)) &&
      (!types || types.has(e.type)) &&
      (f.since === undefined || Date.parse(e.at) >= f.since) &&
      (!q || e.name.toLowerCase().includes(q) || e.type.includes(q)),
  );
}

/** Each camera's newest event, for the wall's Motion label. */
export function latestByCamera(events: readonly EventView[], types?: readonly EventType[]): Map<CameraId, EventView> {
  const out = new Map<CameraId, EventView>();
  for (const e of events) {
    if (types && !types.includes(e.type)) continue;
    const seen = out.get(e.camera);
    if (!seen || e.at > seen.at) out.set(e.camera, e);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Last seen (per computer)

export const SEEN_STORAGE_KEY = "cam-ui:events-seen:v1";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

const storage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

const listeners = new Set<() => void>();
/** In memory when storage is missing or refuses, so the count still clears this session. */
let memory: Iso | null = null;

/** A stored value: `{ "lastSeen": "<iso>" }`, or null when missing or broken. */
export function parseSeen(raw: string | null): Iso | null {
  if (!raw) return null;
  try {
    const v = (JSON.parse(raw) as { lastSeen?: unknown }).lastSeen;
    return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null;
  } catch {
    return null;
  }
}

function write(at: Iso, notify = true): void {
  memory = at;
  try {
    storage()?.setItem(SEEN_STORAGE_KEY, JSON.stringify({ lastSeen: at }));
  } catch {
    // View state only: kept in memory for this session.
  }
  if (notify) listeners.forEach((l) => l());
}

/** When events were last seen on this computer. The first read ever starts it at `now`. */
export function lastSeen(now: number = Date.now()): Iso {
  let stored: Iso | null = null;
  try {
    stored = parseSeen(storage()?.getItem(SEEN_STORAGE_KEY) ?? null);
  } catch {
    stored = null;
  }
  const at = stored ?? memory;
  if (at) return at;
  const start = new Date(now).toISOString();
  // No notify: this may run inside a render (useLastSeen's snapshot), and nothing changed for readers.
  write(start, false);
  return start;
}

/** Marks every event up to `now` seen (opening Events). Answers the previous value, for the unseen dots of this visit. */
export function markSeen(now: number = Date.now()): Iso {
  const previous = lastSeen(now);
  const at = new Date(Math.max(now, Date.parse(previous))).toISOString();
  if (at !== previous) write(at);
  return previous;
}

/** Whether an event is newer than the last visit. */
export const isUnseen = (event: Pick<EventView, "at">, seen: Iso): boolean => Date.parse(event.at) > Date.parse(seen);

/** How many events are unseen (the topbar count). */
export const unseenCount = (events: readonly EventView[], seen: Iso): number => events.reduce((n, e) => n + (isUnseen(e, seen) ? 1 : 0), 0);

/** Subscribes to last seen changes. Returns an unsubscribe. */
export function watchSeen(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The last seen time and `markSeen`, updating when Events marks events seen. */
export function useLastSeen(): { seen: Iso; markSeen: () => Iso } {
  const seen = useSyncExternalStore(watchSeen, () => lastSeen());
  return { seen, markSeen: useCallback(() => markSeen(), []) };
}

/** Tests: forget the in-memory value. */
export function resetSeenMemory(): void {
  memory = null;
}
