/**
 * Events' flat hero (docs/ux/pages/events.md#header, mockup 03): the title,
 * "38 events today, most on Driveway", the Today, Last 14 days and Busiest
 * camera facts, and on the right events per hour for the last 24 hours, one
 * series per event type (Mesh UI's header chart: no gridlines). It counts
 * every event, not only the filtered ones.
 */
import { Metric, PageHero } from "~/components/cam/PageHero";
import { BarChart, ChartLegend, type ChartSeries } from "~/components/charts/BarChart";
import { EVENT_TYPE_COLOR, EVENT_TYPE_LABEL, EVENT_TYPE_ORDER } from "~/lib/chartColors";
import type { EventType, EventView } from "../../../../core/model";
import { startOfDay } from "./EventFilters";

const HOUR = 3_600_000;

export type HeroSummary = { today: number; fortnight: number; busiest: string | null; status: string };

/** The hero's figures: events today (since midnight), in the last 14 days, and the camera with the most today (else in 14 days). */
export function heroSummary(events: ReadonlyArray<EventView>, now: number): HeroSummary {
  const midnight = startOfDay(now);
  const fortnightStart = startOfDay(now, 13);
  const today = events.filter((e) => Date.parse(e.at) >= midnight);
  const fortnight = events.filter((e) => Date.parse(e.at) >= fortnightStart);
  const busiest = mostCommon(today.length ? today : fortnight);
  const n = today.length;
  const status = n === 0 ? "No events today" : `${n} ${n === 1 ? "event" : "events"} today${busiest ? `, most on ${busiest}` : ""}`;
  return { today: n, fortnight: fortnight.length, busiest, status };
}

/** The display name of the camera with the most events (by id: two cameras may share a name). */
function mostCommon(events: ReadonlyArray<EventView>): string | null {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.camera, (counts.get(e.camera) ?? 0) + 1);
  let best: string | null = null;
  for (const [id, c] of counts) if (best === null || c > (counts.get(best) ?? 0)) best = id;
  return best === null ? null : (events.find((e) => e.camera === best)?.name ?? null);
}

const hourLabel = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric" });

/**
 * Events per hour for the 24 hours ending at `now`'s hour (the last slot is
 * the hour now running), one series per type that has events, in series
 * order. Labels: "5 PM yesterday" … "Now"; tooltips "5 PM to 6 PM".
 */
export function hourlySeries(events: ReadonlyArray<EventView>, now: number): { series: ChartSeries[]; labels: string[]; tooltips: string[] } {
  const end = Math.floor(now / HOUR) * HOUR + HOUR;
  const start = end - 24 * HOUR;
  const byType = new Map<EventType, number[]>();
  for (const e of events) {
    const t = Date.parse(e.at);
    if (t < start || t >= end) continue;
    const slot = Math.floor((t - start) / HOUR);
    const values = byType.get(e.type) ?? Array.from({ length: 24 }, () => 0);
    values[slot] = (values[slot] ?? 0) + 1;
    byType.set(e.type, values);
  }
  const series = EVENT_TYPE_ORDER.filter((t) => byType.has(t)).map((t) => ({ id: t, label: EVENT_TYPE_LABEL[t], color: EVENT_TYPE_COLOR[t], values: byType.get(t) ?? [] }));
  const slots = Array.from({ length: 24 }, (_, i) => start + i * HOUR);
  const labels = slots.map((t, i) => (i === 23 ? "Now" : i === 0 ? `${hourLabel(t)}${t < startOfDay(now) ? " yesterday" : ""}` : hourLabel(t)));
  const tooltips = slots.map((t) => `${hourLabel(t)} to ${hourLabel(t + HOUR)}`);
  return { series, labels, tooltips };
}

const sum = (values: ReadonlyArray<number>) => values.reduce((a, b) => a + b, 0);
const count = (v: number) => String(Math.round(v));

export function EventsHero({ events, now, loading, partial }: { events: ReadonlyArray<EventView>; now: number; loading: boolean; partial?: boolean }) {
  const summary = heroSummary(events, now);
  const chart = hourlySeries(events, now);
  return (
    <PageHero
      flat
      className="mb-0"
      title="Events"
      status={<span className="tabular-nums">{loading && events.length === 0 ? "Loading events" : partial ? `Showing the latest ${events.length} events` : summary.status}</span>}
      facts={
        <>
          <Metric label="Today" value={summary.today} />
          <Metric label={partial ? "Loaded" : "Last 14 days"} value={partial ? events.length : summary.fortnight} />
          <Metric label="Busiest camera" value={summary.busiest} />
        </>
      }
      aside={
        <div className="flex w-[420px] min-w-0 flex-col gap-2.5">
          <ChartLegend items={chart.series.map((s) => ({ ...s, value: sum(s.values) }))} format={count} />
          <BarChart
            heightClassName="h-[92px]"
            hideYLabels
            hideGrid
            series={chart.series}
            labels={chart.labels}
            tooltipLabels={chart.tooltips}
            format={count}
            ariaLabel="Events per hour by type, last 24 hours"
            loading={loading && events.length === 0}
            emptyText="No events in the last 24 hours."
          />
        </div>
      }
    />
  );
}
