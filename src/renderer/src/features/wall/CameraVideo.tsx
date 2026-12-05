/**
 * The picture in a wall tile (docs/ux/pages/wall.md, Tile;
 * design-system.md, Video tiles): the camera's live `<video>` from
 * `useWebRtc`, edge to edge (`cover`) or letterboxed (`contain`, "1 x 1").
 *
 * When the stream stops (scrolled away, window hidden, a drop) the last
 * frame stays: `useWebRtc` calls `keepFrame` just before it closes the
 * connection, which copies the frame to a canvas.
 * Until a first frame arrives the tile is blank, except for a camera with
 * no stream to play (`unavailable`: no stream server), which keeps M1's
 * illustrated placeholder. Audio plays only when `muted` is false.
 */
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import type { CameraView } from "../../../../core/model";
import { PlaceholderVideo } from "./PlaceholderVideo";
import type { RtcState } from "./useWebRtc";

type Props = {
  camera: Pick<CameraView, "id" | "displayName" | "settings">;
  stream: MediaStream | null;
  rtc: RtcState;
  muted: boolean;
  fit: "cover" | "contain";
  /** The last frame under a word (Connecting, Reconnecting): 40%. */
  dim: boolean;
  index: number;
  /** Set to a function that copies the current frame to the canvas (for `useWebRtc`'s `beforeStop`). */
  keepFrame: RefObject<(() => void) | null>;
};

export function CameraVideo({ camera, stream, rtc, muted, fit, dim, index, keepFrame }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // "video" while frames play, "frame" while the canvas holds the last one, "none" before any.
  const [shows, setShows] = useState<"none" | "video" | "frame">("none");

  useLayoutEffect(() => {
    keepFrame.current = () => {
      const v = video.current;
      const c = canvas.current;
      if (!v || !c || v.videoWidth === 0 || v.readyState < 2) return;
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      c.getContext("2d")?.drawImage(v, 0, 0);
      setShows("frame");
    };
    return () => {
      keepFrame.current = null;
    };
  }, [keepFrame]);

  useLayoutEffect(() => {
    const v = video.current;
    if (!v) return;
    v.srcObject = stream;
    if (stream) void v.play().catch(() => {});
  }, [stream]);

  const placeholder = shows === "none" && rtc === "unavailable";
  const media = cn("absolute inset-0 size-full", fit === "contain" ? "object-contain" : "object-cover");
  return (
    <div aria-hidden className={cn("absolute inset-0 overflow-hidden", dim && "[&>video]:opacity-40 [&>canvas]:opacity-40")}>
      {placeholder && <PlaceholderVideo camera={camera} fit={fit} dim={dim} index={index} />}
      <canvas ref={canvas} className={cn(media, shows !== "frame" && "invisible")} />
      <video
        ref={video}
        data-camera-video={camera.id}
        muted={muted}
        autoPlay
        playsInline
        disablePictureInPicture
        onPlaying={() => setShows("video")}
        className={cn(media, shows !== "video" && "invisible")}
      />
    </div>
  );
}
