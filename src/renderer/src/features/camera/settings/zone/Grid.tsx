import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { cn } from "~/lib/utils";
import { capture } from "../../usePtz";
import { move, paint, picture, square, type Grid } from "./geometry";

export function usePicture(overlay: HTMLElement | null, camera: string) {
  const [box, setBox] = useState<ReturnType<typeof picture>>(null);
  useLayoutEffect(() => {
    const video = overlay?.parentElement?.querySelector("video");
    if (!overlay || !video || video.dataset.cameraVideo !== camera) {
      setBox(null);
      return;
    }
    const measure = () => {
      const { width, height } = overlay.getBoundingClientRect();
      setBox(video.readyState >= 2 && !video.error && !video.paused && !video.ended && video.checkVisibility({ visibilityProperty: true })
        ? picture(width, height, video.videoWidth, video.videoHeight) : null);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(overlay);
    const events = ["resize", "playing", "pause", "emptied", "waiting", "ended", "error"];
    for (const event of events) video.addEventListener(event, measure);
    measure();
    return () => {
      observer.disconnect();
      for (const event of events) video.removeEventListener(event, measure);
    };
  }, [overlay, camera]);
  return box;
}

type Props = Grid & {
  box: NonNullable<ReturnType<typeof picture>>;
  mask: string;
  add: boolean;
  disabled: boolean;
  update: (mask: string, before: string) => void;
};

export function ZoneGrid({ box, mask, add, disabled, update, ...grid }: Props) {
  const { columns, rows } = grid;
  const [cursor, setCursor] = useState(0);
  // Pointer events can arrive in batches before React paints the next frame.
  const latest = useRef(mask);
  useLayoutEffect(() => { latest.current = mask; }, [mask]);
  const drag = useRef<{ id: number; last: number | null; before: string } | null>(null);
  useLayoutEffect(() => { drag.current = null; }, [disabled, add, box]);

  function stroke(e: PointerEvent<HTMLDivElement>) {
    if (disabled) return;
    const index = square(grid, e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
    if (e.type === "pointerdown") {
      if (e.button !== 0 || drag.current || index === null) return;
      e.preventDefault();
      capture(e.currentTarget, e.pointerId);
      drag.current = { id: e.pointerId, last: null, before: latest.current };
      (e.currentTarget.children[index] as HTMLElement).focus({ preventScroll: true });
    }
    const current = drag.current;
    if (!current || current.id !== e.pointerId || index === current.last) return;
    if (index !== null) {
      latest.current = paint(latest.current, columns, current.last ?? index, index, add);
      update(latest.current, current.before);
    }
    current.last = index;
  }

  function release(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === e.pointerId) drag.current = null;
  }

  return (
    <div role="group" aria-label="Detection area. Use arrow keys to move and Space to toggle a square."
      className="absolute grid touch-none select-none" style={{ ...box, gridTemplateColumns: `repeat(${columns}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)` }}
      onPointerDown={stroke} onPointerMove={stroke} onPointerUp={e => { stroke(e); release(e); }}
      onPointerCancel={release} onLostPointerCapture={release}>
      {[...mask].map((cell, i) => {
        const selected = cell === "1";
        const toggle = () => update(paint(mask, columns, i, i, !selected), mask);
        return (
          <button key={i} type="button" disabled={disabled} tabIndex={i === cursor ? 0 : -1}
            aria-label={`Row ${Math.floor(i / columns) + 1}, column ${i % columns + 1}`} aria-pressed={selected}
            className={cn("relative grid min-h-0 min-w-0 cursor-crosshair place-items-center border-e border-b border-foreground/45 outline-none hover:inset-ring-2 hover:inset-ring-foreground focus-visible:inset-ring-3 focus-visible:inset-ring-foreground",
              selected && "border-primary bg-primary/50")}
            onFocus={() => setCursor(i)}
            onClick={e => { if (e.detail === 0) toggle(); }}
            onKeyDown={e => {
              const next = move(grid, i, e.key);
              if (next === null && e.key !== " ") return;
              e.preventDefault();
              e.stopPropagation();
              if (next !== null) (e.currentTarget.parentElement!.children[next] as HTMLElement).focus();
              else if (!e.repeat && !drag.current) toggle();
            }}>
            {selected && <span aria-hidden className="size-1 rounded-full bg-primary-foreground ring-1 ring-primary" />}
          </button>
        );
      })}
    </div>
  );
}
