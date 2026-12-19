/**
 * The picture in a wall tile (docs/ux/pages/wall.md, Tile;
 * design-system.md, Video tiles): the camera's live `<video>` from
 * `useWebRtc`, edge to edge (`cover`) or letterboxed (`contain`, "1 x 1").
 *
 * When the stream stops (scrolled away, window hidden, a drop) the last
 * frame stays: `useWebRtc` calls `keepFrame` just before it closes the
 * connection, which copies the frame to a canvas.
 * Only actual camera frames may appear here.
 */
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import { StatusDot } from "~/components/ui/status";
import { VideoChip } from "~/components/ui/video-chip";
import { cn } from "~/lib/utils";
import type { CameraView } from "../../../../core/model";
import { ConnectionProgress } from "./TileState";

/** Only a presented frame starts this clock. Offers, retries and canvas copies do not. */
export function recentFrameRemaining(presentedAt: number | null, now: number): number {
  if (presentedAt === null || presentedAt > now) return 0;
  return Math.max(0, 30_000 - (now - presentedAt));
}

type Props = {
  camera: Pick<CameraView, "id" | "displayName" | "settings">;
  stream: MediaStream | null;
  onFrame: (stream: MediaStream) => void;
  muted: boolean;
  fit: "cover" | "contain";
  overlay: string | null;
  stage: 1 | 2 | 3;
  /** Full screen or names hidden: no other status dot is visible. */
  standaloneDot: boolean;
  /** Retain the last frame across a source failure, behind the offline state. */
  offline?: boolean;
  /** Set to a function that copies the current frame to the canvas (for `useWebRtc`'s `beforeStop`). */
  keepFrame: RefObject<(() => void) | null>;
};

export function CameraVideo({ camera, stream, onFrame, muted, fit, overlay, stage, standaloneDot, offline, keepFrame }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // "video" while frames play, "frame" while the canvas holds the last one, "none" before any.
  const [shows, setShows] = useState<"none" | "video" | "frame">("none");
  const presentedAt = useRef<number | null>(null);
  const [recent, setRecent] = useState(false);
  const holding = !!overlay && shows !== "none";

  // No timer or React updates per frame during normal playback. Keep the
  // original deadline across all three stages and the switch to canvas.
  useLayoutEffect(() => {
    if (!holding) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = recentFrameRemaining(presentedAt.current, Date.now());
      setRecent(remaining > 0);
      if (remaining > 0) timer = setTimeout(check, remaining);
    };
    check();
    return () => clearTimeout(timer);
  }, [holding]);

  useLayoutEffect(() => {
    keepFrame.current = () => {
      const v = video.current;
      const c = canvas.current;
      if (shows !== "video") return;
      if (!v || !c || v.videoWidth === 0 || v.readyState < 2) return setShows("none");
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      c.getContext("2d")?.drawImage(v, 0, 0);
      setShows("frame");
    };
    return () => {
      keepFrame.current = null;
    };
  }, [keepFrame, shows]);

  useLayoutEffect(() => {
    const v = video.current;
    if (!v) return;
    v.srcObject = stream;
    if (!stream) return;
    void v.play().catch(() => {});
    let first = true;
    const frame = () => {
      if (v.srcObject !== stream) return;
      presentedAt.current = Date.now();
      if (first) {
        first = false;
        setShows("video");
      }
      onFrame(stream);
      handle = v.requestVideoFrameCallback(frame);
    };
    let handle = v.requestVideoFrameCallback(frame);
    return () => {
      v.cancelVideoFrameCallback(handle);
      // A reused stream otherwise keeps playing in the detached element
      // and retains the old tile and its event listeners.
      v.srcObject = null;
    };
  }, [stream, onFrame]);

  const quiet = holding && recent;
  const progress = quiet ? null : overlay;
  const media = cn("absolute inset-0 size-full", fit === "contain" ? "object-contain" : "object-cover", progress && "opacity-40");
  return (
    <div aria-hidden className={cn("absolute inset-0 overflow-hidden", offline && "invisible")}>
      <canvas ref={canvas} className={cn(media, shows !== "frame" && "invisible")} />
      <video
        ref={video}
        data-camera-video={camera.id}
        muted={muted}
        autoPlay
        playsInline
        disablePictureInPicture
        className={cn(media, shows !== "video" && "invisible")}
      />
      {quiet && standaloneDot && (
        <VideoChip className="pointer-events-none absolute bottom-2.5 left-2.5 group-data-[dropping]/tile:invisible">
          <StatusDot tone="warning" />
        </VideoChip>
      )}
      {progress && <ConnectionProgress overlay={progress} stage={holding ? null : stage} />}
    </div>
  );
}
