// Status from docs/design/design-system.md (Components, Camera state) and the
// camera states in docs/ux/overview.md#camera-states: a dot in the status
// colour plus plain text. No pill outline, fill or uppercase. Ported from
// Mesh UI; its network status words became the camera states.
import type * as React from "react";
import { useEffect, useState, useSyncExternalStore } from "react";

import type { CameraState } from "../../../../core/model";
import { cn } from "~/lib/utils";

export type StatusTone = "success" | "warning" | "destructive" | "info" | "muted";

const DOT: Record<StatusTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  info: "bg-info",
  muted: "bg-muted-foreground/60",
};

function StatusDot({ tone, className }: { tone: StatusTone; className?: string }) {
  return <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT[tone], className)} />;
}

type StatusProps = React.ComponentProps<"span"> & { tone: StatusTone; /** Leave the dot out (Connecting). */ dot?: boolean };

/** "Live", "Offline": the dot plus a `text-xs` label in `text-foreground/80`. */
function Status({ tone, dot = true, className, children, ...props }: StatusProps) {
  return (
    <span
      data-slot="status"
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap font-medium text-xs",
        tone === "muted" ? "text-muted-foreground" : "text-foreground/80",
        className,
      )}
      {...props}
    >
      {dot && <StatusDot tone={tone} />}
      {children}
    </span>
  );
}

/**
 * A camera state, plus Motion (the 30 seconds after a motion event on a live
 * camera) and Missing connection details (an `unsupported` camera the brand
 * gave no complete details for, which a re-import can bring back).
 */
export type CameraLook = CameraState | "motion" | "missing_details";

/**
 * The camera state tokens (design-system.md, Camera state): the one dot and
 * word for each state. `dot: false` is Connecting, which shows only muted text.
 */
const CAMERA_STATUS: Record<CameraLook, { tone: StatusTone; label: string; dot: boolean }> = {
  live: { tone: "success", label: "Live", dot: true },
  motion: { tone: "warning", label: "Motion", dot: true },
  connecting: { tone: "muted", label: "Connecting…", dot: false },
  reconnecting: { tone: "warning", label: "Reconnecting…", dot: true },
  needs_cloud: { tone: "warning", label: "Waiting for Wyze", dot: true },
  off: { tone: "muted", label: "Camera off", dot: true },
  offline: { tone: "destructive", label: "Offline", dot: true },
  unsupported: { tone: "muted", label: "Not supported", dot: true },
  missing_details: { tone: "muted", label: "Missing connection details", dot: true },
};

/**
 * A look whose picture says "Missing connection details" (the tile's
 * watermark) gets the same words on its chip and subtitle, not "Not supported".
 */
function withMissingDetails<L extends { look: CameraLook; watermark: { title: string } | null }>(look: L): L {
  return look.look === "unsupported" && look.watermark?.title === CAMERA_STATUS.missing_details.label ? { ...look, look: "missing_details" } : look;
}

function cameraStatus(state: CameraLook | null | undefined): { tone: StatusTone; label: string; dot: boolean } {
  return CAMERA_STATUS[state ?? "connecting"];
}

/** The state dot and word: the only way to show a camera state (`CameraStateDot` in design-system.md). */
function CameraStatus({ state, className }: { state: CameraLook | null | undefined; className?: string }) {
  const look = cameraStatus(state);
  return (
    <Status tone={look.tone} dot={look.dot} className={className}>
      {look.label}
    </Status>
  );
}

// ---------------------------------------------------------------------------
// Waiting for Wyze: a write that has not answered after a few seconds

/** How long a write runs before the topbar says it is waiting (Wyze's ~30 requests a minute can hold it up to a minute). */
const WAITING_AFTER_MS = 3_000;

/** "Waiting for Wyze…": the topbar's words while a write is held up. */
const WAITING_LABEL = "Waiting for Wyze…";

let waiting = 0;
const waitingListeners = new Set<() => void>();
const bumpWaiting = (delta: number) => {
  const was = waiting > 0;
  waiting += delta;
  if (was !== waiting > 0) for (const l of waitingListeners) l();
};

/** True while any tracked write has run longer than `WAITING_AFTER_MS`. */
const isWaiting = (): boolean => waiting > 0;

/**
 * Runs a write, and while it has not answered after `WAITING_AFTER_MS` the
 * topbar says "Waiting for Wyze…" (`useWaiting`), so a change held by the
 * request budget does not look like nothing happened. Answers what `run` answers.
 */
async function trackWrite<T>(run: Promise<T>, afterMs = WAITING_AFTER_MS): Promise<T> {
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    bumpWaiting(1);
  }, afterMs);
  try {
    return await run;
  } finally {
    clearTimeout(timer);
    if (late) bumpWaiting(-1);
  }
}

/** Whether the topbar shows "Waiting for Wyze…". */
function useWaiting(): boolean {
  const busy = useSyncExternalStore((l) => (waitingListeners.add(l), () => waitingListeners.delete(l)), isWaiting);
  // Keep it a moment once shown, so a write that lands just after does not flicker it.
  const [shown, setShown] = useState(busy);
  useEffect(() => {
    if (busy) return setShown(true);
    const t = setTimeout(() => setShown(false), 400);
    return () => clearTimeout(t);
  }, [busy]);
  return shown;
}

export { CAMERA_STATUS, CameraStatus, cameraStatus, isWaiting, Status, StatusDot, trackWrite, useWaiting, WAITING_AFTER_MS, WAITING_LABEL, withMissingDetails };
