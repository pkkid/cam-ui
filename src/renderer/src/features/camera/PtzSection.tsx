/**
 * The Pan and tilt section of the Camera panel (docs/ux/pages/camera.md,
 * Panel; mockup 02-camera): a round D-pad with Home in the middle, for
 * cameras with `ptz`. A direction repeats while held (usePtz.ts paces it);
 * from the keyboard, Enter or Space on an arrow is one step. The arrow keys
 * and a drag on the video do the same (usePtz), with a faint crosshair
 * (`PtzCrosshair`) where the drag started. Presets come later.
 */
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Crosshair, House } from "lucide-react";
import type * as React from "react";

import { Card, Section } from "~/components/ui/card";
import { videoChip } from "~/components/ui/video-chip";
import { cn } from "~/lib/utils";
import type { PtzDirection } from "../../../../core/model";
import { capture, type Ptz, type PtzDrag } from "./usePtz";

const KEYS: { direction: PtzDirection; label: string; icon: React.ReactNode; at: string }[] = [
  { direction: "up", label: "Tilt up", icon: <ChevronUp />, at: "left-1/2 top-1.5 -translate-x-1/2" },
  { direction: "down", label: "Tilt down", icon: <ChevronDown />, at: "bottom-1.5 left-1/2 -translate-x-1/2" },
  { direction: "left", label: "Pan left", icon: <ChevronLeft />, at: "left-1.5 top-1/2 -translate-y-1/2" },
  { direction: "right", label: "Pan right", icon: <ChevronRight />, at: "right-1.5 top-1/2 -translate-y-1/2" },
];

type Props = Pick<Ptz, "held" | "press" | "release" | "home"> & {
  /** Why it cannot move now (the camera is off, offline or not playing), or null. */
  disabledReason: string | null;
};

export function PtzSection({ held, press, release, home, disabledReason }: Props) {
  const disabled = disabledReason !== null;
  return (
    <Section title="Pan and tilt" tools={<span className="text-muted-foreground text-xs">Arrow keys or drag the video</span>}>
      <Card padded className={cn(disabled && "opacity-60")} title={disabledReason ?? undefined}>
        <div data-slot="ptz-dpad" role="group" aria-label="Pan and tilt" className="relative mx-auto mt-1 size-[148px] rounded-full bg-muted">
          {KEYS.map((k) => (
            <button
              key={k.direction}
              type="button"
              aria-label={k.label}
              title={`${k.label} (hold)`}
              disabled={disabled}
              data-held={held === k.direction || undefined}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                capture(e.currentTarget, e.pointerId);
                press(k.direction);
              }}
              onPointerUp={() => release(k.direction)}
              onPointerCancel={() => release(k.direction)}
              onLostPointerCapture={() => release(k.direction)}
              onClick={(e) => {
                // From the keyboard (no pointer): one step.
                if (e.detail !== 0) return;
                press(k.direction);
                release(k.direction);
              }}
              className={cn(
                "absolute grid size-10 cursor-pointer touch-none select-none place-items-center rounded-full text-muted-foreground outline-none [&_svg]:size-5",
                "hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-muted-foreground",
                "data-held:bg-accent data-held:text-foreground",
                k.at,
              )}
            >
              {k.icon}
            </button>
          ))}
          <button
            type="button"
            aria-label="Home position"
            title="Home position"
            disabled={disabled}
            onClick={home}
            className="absolute top-1/2 left-1/2 grid size-12 -translate-x-1/2 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-card text-foreground/80 shadow-[inset_0_0_0_1px_var(--color-border)] outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default [&_svg]:size-[18px]"
          >
            <House />
          </button>
        </div>
      </Card>
    </Section>
  );
}

/** The faint crosshair where a drag on the video started, placed in the video column. */
export function PtzCrosshair({ drag }: { drag: PtzDrag | null }) {
  if (!drag) return null;
  return (
    <span
      aria-hidden
      data-slot="ptz-crosshair"
      className={cn(videoChip, "pointer-events-none absolute grid size-8 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full opacity-70 [&_svg]:size-4 [&_svg]:text-foreground/80")}
      style={{ left: drag.x, top: drag.y }}
    >
      <Crosshair />
    </span>
  );
}
