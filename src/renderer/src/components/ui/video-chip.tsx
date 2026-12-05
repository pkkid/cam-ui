/**
 * The chip over video (Cam UI, docs/design/design-system.md, Tokens and
 * Video tiles): the one surface for labels, badges and tools that sit on a
 * video. The page background at 72% with a blur, a faint 1px border, 8px
 * radius, `text-xs`. Never a gradient scrim and never pure black or white,
 * so it follows the theme and keeps text at 4.5:1 over any picture.
 *
 * - `VideoChip`: a label (the camera name, "Motion", the stream badge).
 * - `VideoChipButton`: a 28px square icon tool (Mute, Snapshot, Open).
 *
 * Feature files never build their own chip; they use these or `videoChip`.
 */
import type * as React from "react";

import { cn } from "~/lib/utils";

/** The surface every chip over video uses. */
export const videoChip = "rounded-lg border border-border/40 bg-background/72 text-foreground text-xs backdrop-blur-md";

/** A label over video: 24px tall, icons muted at 14px. `mono` for stream figures (the badge). */
function VideoChip({ className, mono = false, ...props }: React.ComponentProps<"span"> & { mono?: boolean }) {
  return (
    <span
      data-slot="video-chip"
      className={cn(
        videoChip,
        "inline-flex h-6 max-w-full items-center gap-1.5 whitespace-nowrap px-2 font-medium",
        "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-foreground/70",
        mono && "font-mono font-normal text-2xs tabular-nums",
        className,
      )}
      {...props}
    />
  );
}

/** A 28px icon tool over video. Give it an `aria-label` and a `title`. */
function VideoChipButton({ className, type = "button", ...props }: React.ComponentProps<"button">) {
  return (
    <button
      data-slot="video-chip-button"
      type={type}
      className={cn(
        videoChip,
        "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center outline-none transition-colors",
        "hover:bg-background/88 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-64",
        "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-foreground/80",
        className,
      )}
      {...props}
    />
  );
}

export { VideoChip, VideoChipButton };
