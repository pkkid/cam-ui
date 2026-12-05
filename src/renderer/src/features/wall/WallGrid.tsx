/**
 * The wall's grid (docs/ux/pages/wall.md, Grid): measures the space it has
 * and places the tiles with layout.ts. Auto fits every tile without
 * scrolling; a fixed layout that holds fewer tiles than the group scrolls
 * vertically, snapping a row at a time. The grid is centred in the space it
 * does not fill.
 */
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { computeGrid, type Grid, type LayoutId, spanSize, TILE_GAP } from "./layout";

type Props = {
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

export function WallGrid({ layout, count, renderTile }: Props) {
  const [ref, size] = useSize<HTMLDivElement>();
  const grid: Grid = computeGrid({ layout, count, width: size.width, height: size.height });
  const ready = size.width > 0 && size.height > 0;
  const big = spanSize(grid, grid.feature);

  return (
    <div
      ref={ref}
      data-wall-grid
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
