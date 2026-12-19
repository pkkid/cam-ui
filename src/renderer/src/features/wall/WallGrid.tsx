/**
 * The wall's grid (docs/ux/pages/wall.md, Grid): measures the space it has
 * and places the tiles with layout.ts. Auto fits every tile without
 * scrolling; a fixed layout that holds fewer tiles than the group scrolls
 * vertically, snapping a row at a time. The grid is centred in the space it
 * does not fill.
 */
import { GripVertical } from "lucide-react";
import { type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { VideoChip } from "~/components/ui/video-chip";
import { cn } from "~/lib/utils";
import { computeGrid, type Grid, type LayoutId, spanSize, TILE_GAP } from "./layout";

type Props = {
  onSwap: (from: string, to: string) => void;
  layout: LayoutId;
  count: number;
  /** Renders tile `i` at its size; `style` places it (the featured tile's span). */
  renderTile: (i: number, size: { width: number; height: number; fill: boolean; style?: React.CSSProperties }) => ReactNode;
};

/** The element's content box, kept up to date. */
function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

// Copy one visible frame at pickup. Never start another player for a drag.
function copyFrame(source: HTMLElement, canvas: HTMLCanvasElement) {
  const video = source.querySelector("video");
  if (!video || video.readyState < 2 || !video.videoWidth || getComputedStyle(video).visibility !== "visible") return;
  canvas.width = 320;
  canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
}

// Native drag on a video can start a media drag or be swallowed by the
// window manager. Capture the pointer on the tile and hit-test on release.
export function WallGrid({ layout, count, renderTile, onSwap }: Props) {
  const drag = useRef<{ source: HTMLElement; x: number; y: number; pointer: number; target?: HTMLElement } | null>(null);
  const preview = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLCanvasElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const cancel = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (preview.current) preview.current.hidden = true;
    if (frame.current?.width) frame.current.width = 0;
    delete d.source.dataset.dragging;
    if (d.target) delete d.target.dataset.dropping;
    if (d.source.hasPointerCapture(d.pointer)) d.source.releasePointerCapture(d.pointer);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") cancel(); };
    window.addEventListener("keydown", key);
    window.addEventListener("blur", cancel);
    return () => {
      cancel();
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", cancel);
    };
  }, []);
  const start = (e: PointerEvent) => {
    const el = e.target as Element;
    const source = el.closest<HTMLElement>("[data-camera]");
    if (!source || !e.isPrimary || e.button !== 0 || el.closest("button, a, input")) return;
    source.setPointerCapture(e.pointerId);
    drag.current = { source, x: e.clientX, y: e.clientY, pointer: e.pointerId };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const ghost = preview.current;
    if (!ghost || !frame.current || !label.current) return;
    if (!d.source.dataset.dragging) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
      d.source.dataset.dragging = "true";
      copyFrame(d.source, frame.current);
      label.current.textContent = d.source.dataset.cameraName ?? "Camera";
      ghost.hidden = false;
    }
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-camera]");
    const x = Math.min(e.clientX + 16, window.innerWidth - ghost.offsetWidth - 8);
    const y = e.clientY + 20 + ghost.offsetHeight <= window.innerHeight ? e.clientY + 20 : e.clientY - ghost.offsetHeight - 20;
    ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    const next = target && target !== d.source && e.currentTarget.contains(target) ? target : undefined;
    if (next === d.target) return;
    if (d.target) delete d.target.dataset.dropping;
    d.target = next;
    if (d.target) d.target.dataset.dropping = "true";
  };
  const finish = (e: PointerEvent) => {
    if (drag.current?.pointer !== e.pointerId) return;
    move(e);
    const from = drag.current.source.dataset.camera;
    const to = drag.current.target?.dataset.camera;
    cancel();
    if (from && to) onSwap(from, to);
  };
  const [ref, size] = useSize<HTMLDivElement>();
  const grid: Grid = computeGrid({ layout, count, width: size.width, height: size.height });
  const ready = size.width > 0 && size.height > 0;
  const big = spanSize(grid, grid.feature);

  return (
    <div
      ref={ref}
      data-wall-grid
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onDragStart={e => e.preventDefault()}
      className={cn("min-h-0 flex-1", grid.scroll ? "snap-y snap-mandatory overflow-y-auto overscroll-contain [scrollbar-width:none]" : "grid place-items-center overflow-hidden")}
    >
      {ready && (
        <div
          className={cn("grid", grid.scroll && "mx-auto")}
          style={{
            gap: TILE_GAP,
            gridTemplateColumns: `repeat(${grid.columns}, ${grid.tileWidth}px)`,
            gridAutoRows: `${grid.tileHeight}px`,
            width: "max-content",
          }}
        >
          {Array.from({ length: count }, (_, i) => {
            const featured = i === 0 && grid.feature > 1;
            const style: React.CSSProperties = {
              scrollSnapAlign: "start",
              ...(featured ? { gridColumn: `span ${grid.feature}`, gridRow: `span ${grid.feature}` } : {}),
            };
            return renderTile(i, {
              width: featured ? big.width : grid.tileWidth,
              height: featured ? big.height : grid.tileHeight,
              fill: grid.fill,
              style,
            });
          })}
        </div>
      )}
      <div
        ref={preview}
        data-drag-preview
        hidden
        aria-hidden
        className="pointer-events-none fixed top-0 left-0 z-50 grid max-w-[160px] grid-cols-1 overflow-hidden rounded-xl border border-foreground/80 bg-muted shadow-xl"
      >
        <canvas ref={frame} width={0} className="col-start-1 row-start-1 aspect-video w-[158px] object-cover [&[width='0']]:hidden" />
        <VideoChip className="col-start-1 row-start-1 m-1.5 max-w-[calc(100%-12px)] self-end justify-self-start">
          <GripVertical />
          <span ref={label} className="truncate" />
        </VideoChip>
      </div>
    </div>
  );
}
