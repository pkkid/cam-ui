/**
 * Events (`#/events`, docs/ux/pages/events.md, mockup 03-events): every
 * camera's motion, sound and person events, newest first, in the 1000px
 * column. The hero (EventsHero), the filter bar (EventFilters), then the
 * list grouped by day (EventList) beside the selected event's player
 * (EventPlayer), and the plan footnote.
 *
 * Reads `event.list` through lib/events.ts's one hook (every 30 s here) and
 * `camera.list` (filter options, models, clip support). Opening Events
 * marks every event seen; the unseen dots stay for this visit, measured
 * from when it opened. `Up` and `Down` move the selection; the player
 * follows.
 *
 * Route params (the today strip links here): `?camera=<id>` starts the
 * Camera filter on that camera, `?event=<id>` selects that event and widens
 * Range until it shows.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import type { PageProps } from "~/app/routes";
import { useHoldPage } from "~/app/pageLoad";
import { execute, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Empty } from "~/components/ui/card";
import { useTopBarPollEvery, useTopBarUpdated } from "~/features/shell/TopBar";
import { EVENT_LIST_PARAMS, EVENTS_POLL_SEC, filterEvents, lastSeen, markSeen, useEvents } from "~/lib/events";
import type { CameraView, EventId, EventView } from "../../../../core/model";
import { cameraOptions, DEFAULT_RANGE, type EventFiltersState, EventFilters, NO_FILTERS, rangeFor, toFilter, typeOptions } from "./EventFilters";
import { toast } from "~/components/ui/toast";
import { EventList, stepSelection } from "./EventList";
import { EventPlayer } from "./EventPlayer";
import { EventsHero } from "./EventsHero";

export const FOOTNOTE = "Clips come from Wyze. How many and how long depends on your Wyze plan.";

/** The filters a route starts with: `?camera=` picks that camera. */
export const initialFilters = (params: Readonly<Record<string, string>>): EventFiltersState => ({ ...NO_FILTERS, cameras: params.camera ? [params.camera] : [] });

/** The selected event: the chosen one while it is in the list, else the first. */
export const shownSelection = (events: ReadonlyArray<Pick<EventView, "id">>, chosen: EventId | null): EventId | null =>
  chosen !== null && events.some((e) => e.id === chosen) ? chosen : (events[0]?.id ?? null);

/** `Up` or `Down` with no modifier: -1 or 1, else null. */
export function arrowStep(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): -1 | 1 | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  return e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : null;
}

/** Anything open over the view (a dialog, popover, menu or list) keeps the arrow keys. */
const OVERLAY = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"][aria-multiselectable]';
const inField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT|VIDEO)$/.test(t.tagName));

function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function EventsView({ params }: PageProps) {
  const got = useEvents("events");
  const cams = useQuery<CameraView[]>("camera.list", undefined, { poll: true });
  const now = useNow(60_000);
  useHoldPage(got.data === undefined && got.error === null);
  useTopBarUpdated(got.fetchedAt);
  useTopBarPollEvery(EVENTS_POLL_SEC.events);

  // Unseen dots are measured from when Events opened; every load while it is open is marked seen.
  const [seen] = useState(() => lastSeen());
  useEffect(() => {
    markSeen();
  }, [got.data]);

  const [filters, setFilters] = useState<EventFiltersState>(() => initialFilters(params));
  const [chosen, setChosen] = useState<EventId | null>(params.event ?? null);

  const [history, setHistory] = useState<EventView[]>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [end, setEnd] = useState(false);
  const all = useMemo(() => {
    const byId = new Map((got.data ?? []).map(e => [e.id, e]));
    for (const e of history) if (!byId.has(e.id)) byId.set(e.id, e);
    return [...byId.values()];
  }, [got.data, history]);
  const oldest = all.at(-1)?.at;
  const partial = !end && (got.data?.length ?? 0) >= EVENT_LIST_PARAMS.limit;
  const canLoad = partial && oldest && Date.parse(oldest) >= (toFilter(filters, now).since ?? 0);
  const loadOlder = async () => {
    if (!canLoad || loadingOlder) return;
    setLoadingOlder(true);
    const res = await execute<EventView[]>("event.list", { ...EVENT_LIST_PARAMS, before: oldest });
    setLoadingOlder(false);
    if (!res.ok) return toast.error("Couldn’t load older events", { detail: res.error.message });
    setHistory([...all, ...res.result]);
    setEnd(res.result.length < EVENT_LIST_PARAMS.limit);
  };
  // A `?event=` link to an event older than the range widens it, once, when the event arrives
  // (a cached list may not have it yet; a later load may).
  const widened = useRef(false);
  useEffect(() => {
    if (widened.current || !params.event) return;
    const target = got.data?.find((e) => e.id === params.event);
    if (!target) return;
    widened.current = true;
    setFilters((f) => ({ ...f, range: rangeFor(Date.parse(target.at), Date.now(), DEFAULT_RANGE) }));
  }, [got.data, params.event]);

  const cameras = useMemo(() => (cams.data ?? []).filter((c) => c.capabilities.includes("events")), [cams.data]);
  const shown = useMemo(() => filterEvents(all, toFilter(filters, now)), [all, filters, now]);
  // Each dropdown counts what the other filters leave, so its numbers match the list it would give.
  const typeOpts = useMemo(() => typeOptions(filterEvents(all, toFilter({ ...filters, types: [] }, now)), filters.types), [all, filters, now]);
  const cameraOpts = useMemo(() => cameraOptions(cameras, filterEvents(all, toFilter({ ...filters, cameras: [] }, now))), [cameras, all, filters, now]);
  const selectedId = shownSelection(shown, chosen);
  const selected = shown.find((e) => e.id === selectedId) ?? null;
  const camera = selected ? cameras.find((c) => c.id === selected.camera) : undefined;

  // Keep watching the selected clip when a new event arrives at the top.
  useEffect(() => {
    if (!chosen && selectedId) setChosen(selectedId);
  }, [chosen, selectedId]);

  const latest = useRef({ shown, selectedId });
  latest.current = { shown, selectedId };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const step = arrowStep(e);
      if (step === null || e.defaultPrevented || inField(e.target) || document.querySelector(OVERLAY)) return;
      e.preventDefault();
      setChosen(stepSelection(latest.current.shown, latest.current.selectedId, step));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <EventsHero events={all} now={now} partial={partial} loading={got.data === undefined && !got.error} />
      <EventFilters value={filters} onChange={setFilters} cameras={cameraOpts} types={typeOpts} />
      {got.error && got.data === undefined ? (
        <div className="rounded-xl border bg-card">
          <Empty><div className="flex flex-col items-center gap-3">Couldn't load events. {got.error.message}
            <Button variant="outline" size="sm" onClick={() => void got.refetch({ fresh: true })}>Retry</Button>
          </div></Empty>
        </div>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(320px,44%)] items-start gap-6">
          <div className="flex min-w-0 flex-col gap-3">
            {shown.length > 0 ? (
              <EventList events={shown} selected={selectedId} onSelect={setChosen} seen={seen} now={now} />
            ) : (
              <EmptyList partial={!!canLoad} anyEvents={all.length > 0} loading={got.data === undefined} onClear={() => setFilters({ ...NO_FILTERS })} />
            )}
            {canLoad && <Button variant="outline" size="sm" disabled={loadingOlder} onClick={() => void loadOlder()}>
              {loadingOlder ? "Loading…" : "Load older events"}
            </Button>}
            <p className="px-1 text-muted-foreground text-xs">{FOOTNOTE}</p>
          </div>
          <div className="sticky top-6">
            {selected && <EventPlayer key={selected.id} event={selected} model={camera?.modelName ?? null} clips={camera ? camera.capabilities.includes("event_clips") : selected.hasClip} now={now} />}
          </div>
        </div>
      )}
    </>
  );
}

export function EmptyList({ anyEvents, loading, partial, onClear }: { partial?: boolean; anyEvents: boolean; loading: boolean; onClear: () => void }) {
  return (
    <div className="rounded-xl border bg-card">
      <Empty>
        {loading ? (
          "Loading events"
        ) : anyEvents ? (
          <div className="flex flex-col items-center gap-3">
            {partial ? "No matches in the events loaded so far." : "No events match these filters."}
            <Button variant="outline" size="sm" onClick={onClear}>
              Clear filters
            </Button>
          </div>
        ) : (
          "No events yet. Motion, sound and person events your cameras record show here."
        )}
      </Empty>
    </div>
  );
}
