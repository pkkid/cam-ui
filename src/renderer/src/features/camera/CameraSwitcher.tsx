/**
 * The last crumb on Camera (docs/ux/pages/camera.md, Topbar): the camera's
 * name as a switcher, ported from Mesh UI's TitleSwitcher. The name is a
 * button with a chevron that fades in on hover or focus; it opens every
 * camera in wall order (status dot, name, model muted on the right), with a
 * filter field past 10 cameras that ranks matches as the command palette
 * does. Up and Down move the highlight, Enter opens, Esc closes.
 *
 * `stepCamera` is Prev and Next (`[` and `]`): the cameras on the wall in
 * wall order, wrapping, plus the open camera when it is hidden.
 */
import { Check, ChevronDown } from "lucide-react";
import { type KeyboardEvent, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Popover, PopoverPopup, PopoverTrigger, popoverItem } from "~/components/ui/popover";
import { StatusDot, cameraStatus } from "~/components/ui/status";
import { Highlight } from "~/features/palette/PaletteResults";
import { matchText, type Range } from "~/features/palette/search";
import { cn } from "~/lib/utils";
import type { CameraView } from "../../../../core/model";

/** Lists longer than this get the filter field. */
export const SWITCHER_FILTER_THRESHOLD = 10;

/** The cameras Prev and Next step through: those on the wall, in wall order, plus `current` where it sits when it is hidden. */
export function stepList(cameras: ReadonlyArray<CameraView>, current: string): CameraView[] {
  return cameras.filter((c) => !c.hidden || c.id === current);
}

/** The camera before (-1) or after (1) `current`, wrapping; null when there is no other camera. */
export function stepCamera(cameras: ReadonlyArray<CameraView>, current: string, dir: -1 | 1): CameraView | null {
  const list = stepList(cameras, current);
  if (list.length < 2) return null;
  const at = list.findIndex((c) => c.id === current);
  if (at < 0) return list[dir === 1 ? 0 : list.length - 1] ?? null;
  return list[(at + dir + list.length) % list.length] ?? null;
}

export type SwitcherHit = { camera: CameraView; ranges: ReadonlyArray<Range> };

/** The switcher's rows: every camera in wall order, or with a query the matches by name (then model), best first. */
export function switcherHits(query: string, cameras: ReadonlyArray<CameraView>): SwitcherHit[] {
  if (!query.trim()) return cameras.map((camera) => ({ camera, ranges: [] }));
  return cameras
    .flatMap((camera, i) => {
      const byName = matchText(query, camera.displayName);
      const byModel = byName ? null : matchText(query, camera.modelName);
      const m = byName ?? byModel;
      return m ? [{ camera, ranges: byName ? byName.ranges : [], score: byName ? m.score : m.score / 2, i }] : [];
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ camera, ranges }) => ({ camera, ranges }));
}

type Props = {
  camera: CameraView;
  /** Every camera, in wall order (`camera.list`). */
  cameras: ReadonlyArray<CameraView>;
  /** Opens another camera. */
  onPick: (id: string) => void;
};

export function CameraSwitcher({ camera, cameras, onPick }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`${camera.displayName}: switch to another camera`}
        className="group/title no-drag inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-start focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="min-w-0 truncate">{camera.displayName}</span>
        <ChevronDown
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-100 group-focus-visible/title:opacity-100 group-data-popup-open/title:opacity-100"
        />
      </PopoverTrigger>
      {open && (
        <SwitcherPopup
          cameras={cameras}
          currentId={camera.id}
          onPick={(id) => {
            setOpen(false);
            if (id !== camera.id) onPick(id);
          }}
        />
      )}
    </Popover>
  );
}

function SwitcherPopup({ cameras, currentId, onPick }: { cameras: ReadonlyArray<CameraView>; currentId: string; onPick: (id: string) => void }) {
  const searchable = cameras.length > SWITCHER_FILTER_THRESHOLD;
  const [query, setQuery] = useState("");
  const hits = useMemo(() => switcherHits(query, cameras), [query, cameras]);
  const currentAt = hits.findIndex((h) => h.camera.id === currentId);
  const [highlight, setHighlight] = useState(Math.max(currentAt, 0));
  const at = Math.min(highlight, hits.length - 1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the highlighted row (the open camera at first) in view.
  useLayoutEffect(() => {
    listRef.current?.querySelector(`[data-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length > 0) setHighlight(Math.max(0, Math.min(hits.length - 1, at + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Home" && !searchable) {
      e.preventDefault();
      setHighlight(0);
    } else if (e.key === "End" && !searchable) {
      e.preventDefault();
      setHighlight(hits.length - 1);
    } else if (e.key === "Enter") {
      const hit = hits[at];
      if (!hit) return;
      e.preventDefault();
      onPick(hit.camera.id);
    }
  };

  const optionId = (i: number) => `camera-switcher-${i}`;
  return (
    <PopoverPopup initialFocus={searchable ? inputRef : listRef} className="max-h-[min(60vh,var(--available-height))] w-[300px]" onKeyDown={onKeyDown}>
      {searchable && (
        <div className="border-border/60 border-b p-1.5">
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-expanded
            aria-controls="camera-switcher-list"
            aria-activedescendant={hits[at] ? optionId(at) : undefined}
            aria-label="Find cameras"
            placeholder="Find a camera"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlight(0);
            }}
            className="h-7 w-full rounded-lg border border-input bg-background px-2.5 text-xs outline-none placeholder:text-placeholder focus-visible:ring-2 focus-visible:ring-ring dark:bg-input/32 [&::-webkit-search-cancel-button]:appearance-none"
          />
        </div>
      )}
      <div
        ref={listRef}
        id="camera-switcher-list"
        role="listbox"
        tabIndex={-1}
        aria-label="Cameras"
        aria-activedescendant={!searchable && hits[at] ? optionId(at) : undefined}
        className="scroll-fade-y min-h-0 flex-1 overflow-y-auto p-1 outline-none"
      >
        {hits.length === 0 && <div className="px-2.5 py-1.5 text-muted-foreground">No cameras match.</div>}
        {hits.map((hit, i) => {
          const status = cameraStatus(hit.camera.state);
          return (
            <div
              key={hit.camera.id}
              id={optionId(i)}
              data-index={i}
              role="option"
              aria-selected={hit.camera.id === currentId}
              data-highlighted={i === at ? "" : undefined}
              onMouseMove={() => i !== at && setHighlight(i)}
              onClick={() => onPick(hit.camera.id)}
              className={popoverItem}
            >
              <Check aria-hidden className={cn(hit.camera.id !== currentId && "invisible")} />
              <span title={status.label} className="flex w-1.5 shrink-0 items-center">
                {status.dot && <StatusDot tone={status.tone} />}
                <span className="sr-only">{status.label}</span>
              </span>
              <span className="min-w-0 flex-1 truncate text-foreground">
                <Highlight text={hit.camera.displayName} ranges={hit.ranges} />
              </span>
              <span className="max-w-[45%] shrink truncate text-muted-foreground">{hit.camera.modelName}</span>
            </div>
          );
        })}
      </div>
    </PopoverPopup>
  );
}
