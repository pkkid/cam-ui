/**
 * The Camera view's player (docs/ux/pages/camera.md, Video;
 * design-system.md, `VideoPlayer`): the wall's player (`useWebRtc` and
 * CameraVideo) at the largest 16:9 size the column allows, with the card
 * radius, letterboxed inside the video box on the theme's muted surface (as
 * the wall's 1 x 1), and the control bar under it at the same width.
 *
 * It streams while the camera is live (or connecting on the WebRTC path,
 * which dials on its first viewer: `dialsOnViewer`) and the window has not been hidden for
 * 30s, and always asks for HD unless the camera has a saved quality: the wall
 * may have switched the running stream to SD for a small tile. A camera with
 * no picture shows the wall's state watermark (Camera off with Turn on,
 * Offline with Retry, Not supported) in the box instead.
 *
 * Mute starts on (as every wall tile); M or the button flips it. Full screen
 * puts the video box alone on the screen.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { execute } from "~/app/useCommand";
import { cn } from "~/lib/utils";
import { CameraVideo } from "~/features/wall/CameraVideo";
import type { TileLook } from "~/features/wall/cameraState";
import { TileState } from "~/features/wall/TileState";
import { useCameraAudio } from "~/features/wall/useCameraAudio";
import { useReducedQuality } from "~/features/wall/adaptiveQuality";
import { connectionStage, dialsOnViewer, playerWanted, playingQuality, useHiddenTooLong, useWebRtc, withConnection } from "~/features/wall/useWebRtc";
import type { CameraView, Quality, StreamStatus } from "../../../../core/model";
import { ControlBar } from "./ControlBar";

/** The control bar's height plus the gap above it, which the video leaves free in a short column. */
const BAR_SPACE = "42px";

/** The quality the view asks for: the saved one, else HD. */
export const viewQuality = (saved: Quality | undefined): Quality => saved ?? "hd";

/**
 * Whether the view should switch the running stream to HD (unsaved): the
 * camera can, nothing is saved, and it plays at SD (the wall's small-tile choice).
 */
export function needsHdSwitch(camera: Pick<CameraView, "capabilities">, stream: StreamStatus | undefined, saved: Quality | undefined): boolean {
  if (stream?.path === "webrtc" || saved || !camera.capabilities.includes("quality") || stream?.state !== "live") return false;
  return playingQuality(stream.height) === "sd";
}

/** Mute or unmute (the button and M): silent becomes audible, at full volume when the slider sat at zero. */
export function toggledSound({ muted, volume }: { muted: boolean; volume: number }): { muted: boolean; volume: number } {
  if (muted || volume === 0) return { muted: false, volume: volume === 0 ? 1 : volume };
  return { muted: true, volume };
}

type Props = {
  camera: CameraView;
  stream: StreamStatus | undefined;
  /** The view's look before the connection is known (`tileLook`). */
  look: TileLook;
  savedQuality: Quality | undefined;
  onQuality: (q: Quality) => void;
  onRetry: () => void;
  retrying: boolean;
  onTurnOn?: () => void;
  turnOnTitle?: string;
  /** Null hides Snapshot; `run` undefined shows it disabled with `title`. */
  snapshot: { run?: () => void; title: string } | null;
  /** The look once the connection is known, for the subtitle. */
  onLook?: (look: TileLook) => void;
  overlayRef?: React.Ref<HTMLDivElement>;
};

export function VideoPane({ camera, stream, savedQuality, onQuality, onRetry, retrying, onTurnOn, turnOnTitle, snapshot, onLook, ...props }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const keepFrame = useRef<(() => void) | null>(null);
  const hidden = useHiddenTooLong(false);
  const [playerRetry, setPlayerRetry] = useState(0);
  const rtc = useWebRtc(camera.id, playerWanted(props.look.picture, stream) && !hidden, {
    epoch: playerRetry,
    beforeStop: keepFrame,
    dialing: dialsOnViewer(stream),
    talk: camera.capabilities.includes("talk"),
    visibleOffline: !hidden && stream?.state === "offline" && camera.on,
  });
  const look = withConnection(props.look, rtc.state, camera.displayName);
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState(1);
  useCameraAudio(rtc.listen, rtc.state === "live" && !muted && volume > 0, volume);
  const fullscreen = useFullscreen(box);
  const playing = look.picture === "live";

  useEffect(() => onLook?.(look), [look.look, onLook]);

  const reduced = useReducedQuality(camera, stream, savedQuality, rtc.state === "live");
  const switchHd = !reduced && !hidden && needsHdSwitch(camera, stream, savedQuality);
  const switchSd = reduced && !hidden && stream?.state === "live" && playingQuality(stream.height) === "hd";
  useEffect(() => {
    if (switchHd || switchSd) void execute("stream.quality.set", { camera: camera.id, quality: switchSd ? "sd" : "hd", save: false });
  }, [switchHd, switchSd, camera.id]);

  // One toggle for the button and M: unmuting at zero volume brings the sound back.
  const toggleMute = useCallback(() => {
    const next = toggledSound({ muted, volume });
    setMuted(next.muted);
    setVolume(next.volume);
  }, [muted, volume]);

  // M mutes or unmutes, outside fields and with no modifier.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || (e.key !== "m" && e.key !== "M") || inField(e.target) || !playing) return;
      e.preventDefault();
      toggleMute();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playing, toggleMute]);
  const changeVolume = (v: number) => {
    setVolume(v);
    setMuted(v === 0);
  };
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void box.current?.requestFullscreen().catch(() => {});
  };

  return (
    <div
      className="mx-auto flex w-full flex-col gap-2.5 min-[1100px]:w-[min(100cqw,calc((100cqh-var(--bar-space))*16/9))]"
      style={{ "--bar-space": BAR_SPACE } as React.CSSProperties}
    >
      <div
        ref={box}
        data-camera={camera.id}
        data-state={look.look}
        data-rtc={rtc.state}
        aria-label={look.label}
        role={playing ? "group" : "img"}
        onDoubleClick={e => { if (!(e.target as Element).closest("[data-video-overlay]")) toggleFullscreen(); }}
        // Letterboxed on the theme's muted surface, as the wall's 1 x 1 (literal black is not allowed: video-chip.test.ts).
        className={cn("relative aspect-video w-full overflow-hidden rounded-xl border border-border/60 bg-muted", fullscreen && "rounded-none border-0 bg-background")}
      >
        {(look.picture !== "none" || look.state === "offline") && (
          <CameraVideo
            key={camera.id} camera={camera} stream={rtc.stream} onFrame={rtc.frame} keepFrame={keepFrame}
            muted={muted} fit="contain" offline={look.state === "offline"}
            overlay={look.overlay} stage={connectionStage(rtc, props.look.state)} standaloneDot={fullscreen}
          />
        )}
        <TileState look={look} width={box.current?.clientWidth ?? 800} onRetry={rtc.state === "unavailable" ? () => setPlayerRetry(n => n + 1) : onRetry} retrying={retrying} onTurnOn={onTurnOn} turnOnTitle={turnOnTitle} />
        {playing && <div ref={props.overlayRef} data-video-overlay className="absolute inset-0 empty:pointer-events-none" />}
      </div>
      <ControlBar
        talk={stream?.talk && camera.capabilities.includes("talk") && rtc.state === "live" && rtc.channel ? { camera: camera.id, channel: rtc.channel } : null}
        look={look}
        playing={playing}
        muted={muted}
        onToggleMute={toggleMute}
        volume={volume}
        onVolume={changeVolume}
        quality={camera.capabilities.includes("quality") ? reduced ? "sd" : viewQuality(savedQuality) : null}
        onQuality={onQuality}
        snapshot={snapshot}
        fullscreen={fullscreen}
        onFullscreen={toggleFullscreen}
      />
    </div>
  );
}

const inField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** Whether `ref`'s element is the full screen element. */
function useFullscreen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => setOn(document.fullscreenElement !== null && document.fullscreenElement === ref.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [ref]);
  return on;
}
