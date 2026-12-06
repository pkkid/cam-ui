/**
 * Gallery entries for the pieces Events' header is built from (M5.4): the
 * flat hero with the header chart in its aside, the bar chart alone (header
 * style, gridded and empty), and the filter bar with search, the Camera and
 * Type multi dropdowns, Range and chips. Invented data, deterministic so
 * screenshots repeat. No Events logic: that is the Events view's.
 */
import { CalendarDays, Cctv, Tag } from "lucide-react";
import { useRef, useState } from "react";

import { PageHero, Metric } from "~/components/cam/PageHero";
import { BarChart, ChartLegend, type ChartSeries } from "~/components/charts/BarChart";
import { Card, Section } from "~/components/ui/card";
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
import { Status } from "~/components/ui/status";
import { cn } from "~/lib/utils";

/** 24 hourly slots ending now: quiet overnight, busier in the afternoon. Seeded so every render matches. */
function hourly(seed: number, scale: number, peak: number): number[] {
  let s = seed >>> 0;
  const next = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  return Array.from({ length: 24 }, (_, i) => (i < 6 ? (next() < 0.15 ? 1 : 0) : Math.round(next() * scale * (1 + (i > 13 && i < 18 ? peak : 0)))));
}

const SERIES: ChartSeries[] = [
  { id: "motion", label: "Motion", color: "var(--series-orange)", values: hourly(9, 2, 1) },
  { id: "person", label: "Person", color: "var(--series-blue)", values: hourly(19, 1, 0.6) },
  { id: "sound", label: "Sound", color: "var(--series-purple)", values: hourly(29, 0.6, 0) },
  { id: "vehicle", label: "Vehicle", color: "var(--series-aqua)", values: hourly(39, 0.8, 0) },
];

/** "5 PM" for each of the 24 hours ending at 4 PM, as the Events chart labels them. */
const HOURS = Array.from({ length: 24 }, (_, i) => {
  const h = (17 + i) % 24;
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
});
const LABELS = HOURS.map((h, i) => (i === 0 ? `${h} yesterday` : i === 23 ? "Now" : h));
const TIPS = HOURS.map((h, i) => `${h} to ${HOURS[(i + 1) % 24]}`);

const sum = (values: ReadonlyArray<number>) => values.reduce((a, b) => a + b, 0);
const count = (v: number) => String(Math.round(v));

function HeaderChart({ series = SERIES, loading = false, className }: { series?: ChartSeries[]; loading?: boolean; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2.5", className)}>
      <ChartLegend items={series.map((s) => ({ ...s, value: sum(s.values) }))} format={count} />
      <BarChart
        heightClassName="h-[92px]"
        hideYLabels
        hideGrid
        series={series}
        labels={LABELS}
        tooltipLabels={TIPS}
        format={count}
        ariaLabel="Events per hour by type, last 24 hours"
        loading={loading}
        emptyText="No events in the last 24 hours."
      />
    </div>
  );
}

export function HeroGallery() {
  const total = sum(SERIES.flatMap((s) => s.values));
  return (
    <Section title="Page hero" subtitle="The flat hero with the header chart in its aside" id="gallery-hero">
      <PageHero
        flat
        className="mb-0"
        title="Events"
        status={
          <>
            <Status tone="success">Live</Status>
            <span className="tabular-nums">{total} events today · most on Driveway</span>
          </>
        }
        facts={
          <>
            <Metric label="Today" value={total} />
            <Metric label="Last 14 days" value={412} />
            <Metric label="Busiest camera" value="Driveway" />
          </>
        }
        aside={<HeaderChart className="w-[420px]" />}
      />
    </Section>
  );
}

export function ChartGallery() {
  const empty = SERIES.map((s) => ({ ...s, values: s.values.map(() => 0) }));
  return (
    <Section title="Bar chart" subtitle="Stacked per hour; gridded with y labels, and empty" id="gallery-charts">
      <div className="grid gap-2 md:grid-cols-2">
        <Card padded>
          <BarChart heightClassName="h-36" series={SERIES} labels={LABELS} tooltipLabels={TIPS} format={count} ariaLabel="Events per hour by type" />
        </Card>
        <Card padded>
          <HeaderChart series={empty} />
        </Card>
      </div>
    </Section>
  );
}

const CAMERAS: FilterOption[] = [
  { value: "front-door", label: "Front door", count: 14 },
  { value: "driveway", label: "Driveway", count: 22 },
  { value: "backyard", label: "Backyard", count: 6 },
  { value: "garage", label: "Garage", count: 3 },
  { value: "nursery", label: "Nursery", count: 2 },
];
const TYPES: FilterOption[] = [
  { value: "motion", label: "Motion", count: 24 },
  { value: "person", label: "Person", count: 8 },
  { value: "sound", label: "Sound", count: 4 },
  { value: "vehicle", label: "Vehicle", count: 2 },
];
const RANGES: FilterOption[] = [
  { value: "today", label: "Today" },
  { value: "3d", label: "Last 3 days" },
  { value: "14d", label: "Last 14 days" },
];

export function FilterBarGallery() {
  const searchRef = useRef<HTMLInputElement | null>(null);
  useSlashFocus(searchRef);
  const [search, setSearch] = useState("");
  const [cameras, setCameras] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>(["person", "motion"]);
  const [range, setRange] = useState<string | null>("3d");
  const chips: FilterChip[] = [];
  if (cameras.length > 0) chips.push({ key: "camera", text: `Camera: ${multiSummary(cameras, CAMERAS, "", "cameras")}`, onRemove: () => setCameras([]) });
  if (types.length > 0) chips.push({ key: "type", text: `Type: ${multiSummary(types, TYPES, "", "types")}`, onRemove: () => setTypes([]) });
  return (
    <Section title="Filter bar" subtitle="Search, multi dropdowns, range and removable chips" id="gallery-filter-bar">
      <FilterBar
        chips={chips}
        onClearAll={() => {
          setCameras([]);
          setTypes([]);
        }}
      >
        <FilterSearch inputRef={searchRef} value={search} onValueChange={setSearch} placeholder="Search events" aria-label="Search events" />
        <FilterMultiDropdown label="Camera" icon={Cctv} values={cameras} options={CAMERAS} onChange={setCameras} anyLabel="All cameras" plural="cameras" />
        <FilterMultiDropdown label="Type" icon={Tag} values={types} options={TYPES} onChange={setTypes} anyLabel="All types" plural="types" />
        <FilterBarEnd>
          <FilterDropdown label="Range" icon={CalendarDays} value={range} options={RANGES} onChange={setRange} />
        </FilterBarEnd>
      </FilterBar>
    </Section>
  );
}
