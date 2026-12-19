/**
 * One wall tile (docs/ux/pages/wall.md, Tile; design-system.md, Video tiles):
 * the live picture (CameraVideo over `useWebRtc`), or the state in its
 * place (TileState), with chips on the one `videoChip` surface:
 *
 * - bottom left, the name chip: status dot then the name, plus "Motion" in
 *   the warning colour for 30s after the camera's latest motion or person
 *   event (`useEvents`, polled every 60s off Events, 30s on it);
 * - top left on hover, the stream badge ("HD · LAN"), unless Settings hides it;
 * - top right on hover and focus, the tools: Mute or unmute, Snapshot and
 *   the light, Spotlight or else Floodlight (each only when the camera can,
 *   from `tileActions`; the light shows on or off and is disabled with why
 *   while the camera is offline or off), then Open.
 *
 * The tile streams while its camera is live (or connecting on the WebRTC
 * path, which dials on its first viewer: `dialsOnViewer`), it is in view and the window
 * has not been hidden for 30s (`streamWanted`); a stopped tile keeps its
 * last frame. Connecting and Reconnecting follow the real connection. With
 * no saved quality, the tile asks the stream server for the quality its
 * width calls for (`qualityFor`), without saving it.
 *
 * The tile is focusable; Enter or a double-click opens Camera, right-click
 * opens the tile menu, M mutes or unmutes, S takes a snapshot, and dragging it onto another tile swaps them. Hover
 * never changes the border. A drop target shows an inset outline and Swap.
 */
import { ArrowLeftRight, Camera, Lightbulb, LightbulbOff, Maximize2, Volume2, VolumeX } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import { affectedBy, execute, invalidate } from "~/app/useCommand";
import { StatusDot, cameraStatus, trackWrite, withMissingDetails } from "~/components/ui/status";
import { toast } from "~/components/ui/toast";
import { VideoChip, VideoChipButton } from "~/components/ui/video-chip";
import { useEvents } from "~/lib/events";
import { cn } from "~/lib/utils";
import type { CameraView, Iso, Quality, StreamStatus } from "../../../../core/model";
import { lightWrite, type TileActions } from "./TileMenu";
import { CameraVideo } from "./CameraVideo";
import { MOTION_MS, motionTimes, streamBadge, type TileLook, withMotion } from "./cameraState";
import { TileState } from "./TileState";
import { useCameraAudio } from "~/features/wall/useCameraAudio";
import { useReducedQuality } from "./adaptiveQuality";
import { connectionStage, dialsOnViewer, playerWanted, playingQuality, qualityDelay, qualityFor, useHiddenTooLong, useInView, useWebRtc, withConnection } from "./useWebRtc";
import type { WallSettings } from "./useWallPrefs";

type Props = {
  camera: CameraView;
  stream: StreamStatus | undefined;
  look: TileLook;
  /** The tile's size in px, and whether it letterboxes ("1 x 1"). */
  width: number;
  height: number;
  fill: boolean;
  style?: CSSProperties;
  onOpen: () => void;
  onRetry: () => void;
  retrying: boolean;
  onTurnOn?: () => void;
  turnOnTitle?: string;
  /** Settings' Wall options (names, badge, small-tile quality, background streams). */
  wall: WallSettings;
  /** The camera's saved quality (`stream.quality.set`), if any. */
  savedQuality: Quality | undefined;
  muted: boolean;
  onToggleMute: () => void;
  /** Bumped by Reconnect: starts a fresh connection. */
  epoch: number;
  /** From `tileActions`. */
  actions: TileActions;
  onSnapshot: () => void;
};

/** Switches the tile's light (spotlight or floodlight): refetches, a toast on failure, "Waiting for Wyze…" while slow. */
async function switchLight(camera: CameraView, light: TileActions["light"]): Promise<void> {
  const w = lightWrite(camera, light);
  const res = await trackWrite(execute(w.id, w.params));
  invalidate(affectedBy(w.id));
  if (!res.ok) toast.error(w.failure, { detail: res.error.message });
}

export function CameraTile(props: Props) {
  const { camera, stream, width, height, fill, style, onOpen, onRetry, retrying, onTurnOn, turnOnTitle, wall, savedQuality, muted, onToggleMute, epoch, actions, onSnapshot } = props;
  const [switching, setSwitching] = useState(false);

  const tile = useRef<HTMLDivElement>(null);
  const inView = useInView(tile);
  const hidden = useHiddenTooLong(wall.keepStreams);
  const playable = playerWanted(props.look.picture, stream);
  const keepFrame = useRef<(() => void) | null>(null);
  const [playerRetry, setPlayerRetry] = useState(0);
  const visible = inView && !hidden;
  const rtc = useWebRtc(camera.id, playable && visible, {
    epoch: epoch + playerRetry,
    beforeStop: keepFrame,
    dialing: dialsOnViewer(stream),
    visibleOffline: visible && stream?.state === "offline" && camera.on,
  });
  const motion = useMotion(camera.id);
  // "Missing connection details" on its state as on its watermark.
  useCameraAudio(rtc.listen, rtc.state === "live" && !muted, 1);
  const look = withMissingDetails(withConnection(withMotion(props.look, camera.displayName, motion.at, motion.now), rtc.state, camera.displayName));
  const status = cameraStatus(look.look);
  const badge = wall.showBadge && !look.overlay ? streamBadge(stream) : null;
  useTileQuality(camera, stream, width, savedQuality, wall.smallQuality, rtc.state === "live");

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onOpen();
    } else if ((e.key === "m" || e.key === "M") && !e.ctrlKey && !e.metaKey && !e.altKey && look.picture === "live") {
      e.preventDefault();
      onToggleMute();
    } else if ((e.key === "s" || e.key === "S") && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && actions.snapshot.shown && actions.snapshot.blocked === null) {
      e.preventDefault();
      onSnapshot();
    }
  };
  return (
    <div
      ref={tile}
      role="button"
      tabIndex={0}
      aria-label={look.label}
      data-camera={camera.id}
      data-camera-name={wall.showNames ? camera.displayName : undefined}
      data-state={look.look}
      data-rtc={rtc.state}
      onDoubleClick={(e) => { if (!(e.target as Element).closest("button")) onOpen(); }}
      onKeyDown={onKeyDown}
      style={{ width, height, ...style }}
      className={cn(
        "group/tile relative cursor-grab select-none overflow-hidden rounded-xl border border-border/60 bg-muted outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "data-[dragging]:cursor-grabbing data-[dragging]:opacity-40",
      )}
    >
      {(look.picture !== "none" || look.state === "offline") && (
        <CameraVideo
          key={camera.id} camera={camera} stream={rtc.stream} onFrame={rtc.frame} keepFrame={keepFrame}
          muted={muted} fit={fill ? "contain" : "cover"} offline={look.state === "offline"}
          overlay={look.overlay} stage={connectionStage(rtc, props.look.state)} standaloneDot={!wall.showNames}
        />
      )}
      <TileState look={look} width={width} onRetry={rtc.state === "unavailable" ? () => setPlayerRetry(n => n + 1) : onRetry} retrying={retrying} onTurnOn={onTurnOn} turnOnTitle={turnOnTitle} />

      {badge && (
        <VideoChip mono className="absolute top-2.5 left-2.5 opacity-0 transition-opacity duration-150 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 group-data-[dragging]/tile:invisible group-data-[dropping]/tile:invisible">
          {badge}
        </VideoChip>
      )}

      <div className="absolute top-2.5 right-2.5 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100 group-data-[dragging]/tile:invisible group-data-[dropping]/tile:invisible">
        <VideoChipButton aria-label={muted ? "Unmute" : "Mute"} aria-pressed={!muted} title={muted ? "Unmute (M)" : "Mute (M)"} onClick={onToggleMute} disabled={look.picture !== "live"}>
          {muted ? <VolumeX /> : <Volume2 />}
        </VideoChipButton>
        {actions.snapshot.shown && (
          <VideoChipButton aria-label="Snapshot" title={actions.snapshot.blocked ?? "Snapshot (S)"} onClick={onSnapshot} disabled={actions.snapshot.blocked !== null}>
            <Camera />
          </VideoChipButton>
        )}
        {actions.light.shown && (
          <VideoChipButton
            aria-label={actions.light.label}
            aria-pressed={actions.light.on}
            title={actions.light.blocked ?? `${actions.light.label} ${actions.light.on ? "on" : "off"}`}
            onClick={() => {
              setSwitching(true);
              void switchLight(camera, actions.light).finally(() => setSwitching(false));
            }}
            disabled={switching || actions.light.blocked !== null}
          >
            {actions.light.on ? <Lightbulb /> : <LightbulbOff />}
          </VideoChipButton>
        )}
        <VideoChipButton aria-label="Open" title="Open (Enter)" onClick={onOpen}>
          <Maximize2 />
        </VideoChipButton>
      </div>

      {(wall.showNames || look.motion) && (
        <VideoChip className="absolute bottom-2.5 left-2.5 max-w-[calc(100%-20px)]">
          {status.dot && <StatusDot tone={status.tone} />}
          {wall.showNames && <span className="truncate">{camera.displayName}</span>}
          {look.motion && <span className="font-medium text-warning">Motion</span>}
        </VideoChip>
      )}
      <div aria-hidden className="pointer-events-none absolute inset-0 hidden place-items-center rounded-[inherit] border-[3px] border-foreground bg-background/25 inset-ring inset-ring-background/70 group-data-[dropping]/tile:grid">
        <VideoChip className="h-8 gap-2 px-3 text-sm [&_svg]:size-4 [&_svg]:text-foreground">
          <ArrowLeftRight /> Swap
        </VideoChip>
      </div>
    </div>
  );
}

/**
 * The camera's latest motion or person event (the one shared `event.list`
 * query) and a clock that ticks once more when its 30 seconds end, so
 * Motion clears on time between polls.
 */
function useMotion(id: string): { at: Iso | null; now: number } {
  const { data } = useEvents("elsewhere");
  const times = useMemo(() => motionTimes(data ?? []), [data]);
  const at = times.get(id) ?? null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!at) return;
    const left = Date.parse(at) + MOTION_MS - Date.now();
    if (!(left > 0)) return;
    const t = setTimeout(() => setNow(Date.now()), left + 50);
    return () => clearTimeout(t);
  }, [at]);
  return { at, now };
}

/**
 * With no saved quality, asks the stream server for the quality the tile's
 * width calls for once the stream plays at another one, without saving it
 * (`stream.quality.set` with `save: false`). Waits for resizes to settle.
 */
function useTileQuality(camera: CameraView, stream: StreamStatus | undefined, width: number, saved: Quality | undefined, small: Quality, playing: boolean): void {
  const reduced = useReducedQuality(camera, stream, saved, playing);
  const want = reduced ? "sd" : qualityFor(width, saved, small);
  const current = stream?.state === "live" ? playingQuality(stream.height) : null;
  const switchable = stream?.path !== "webrtc" && !saved && playing && width > 0 && camera.capabilities.includes("quality");
  useEffect(() => {
    if (!switchable || current === null || current === want) return;
    const t = setTimeout(() => void execute("stream.quality.set", { camera: camera.id, quality: want, save: false }), reduced ? 0 : qualityDelay(want));
    return () => clearTimeout(t);
  }, [switchable, current, want, camera.id, reduced]);
}
