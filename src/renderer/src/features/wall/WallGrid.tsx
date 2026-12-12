/**
 * The wall's grid (docs/ux/pages/wall.md, Grid): measures the space it has
 * and places the tiles with layout.ts. Auto fits every tile without
 * scrolling; a fixed layout that holds fewer tiles than the group scrolls
 * vertically, snapping a row at a time. The grid is centred in the space it
 * does not fill.
 */
import { type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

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

// Native drag on a video can start a media drag or be swallowed by the
// window manager. Capture the pointer on the tile and hit-test on release.
export function WallGrid({ layout, count, renderTile, onSwap }: Props) {
  const drag = useRef<{ source: HTMLElement; x: number; y: number; pointer: number; target?: HTMLElement } | null>(null);
  const cancel = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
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
    if (!d.source.dataset.dragging && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
    d.source.dataset.dragging = "true";
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-camera]");
    if (d.target) delete d.target.dataset.dropping;
    d.target = target && target !== d.source && e.currentTarget.contains(target) ? target : undefined;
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
    </div>
  );
}
