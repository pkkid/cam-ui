// Status from docs/design/design-system.md (Components, Camera state) and the
// camera states in docs/ux/overview.md#camera-states: a dot in the status
// colour plus plain text. No pill outline, fill or uppercase. Ported from
// Mesh UI; its network status words became the camera states.
import type * as React from "react";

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

/** A camera state, plus Motion: the 30 seconds after a motion event on a live camera. */
export type CameraLook = CameraState | "motion";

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
};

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

export { CAMERA_STATUS, CameraStatus, cameraStatus, Status, StatusDot };
