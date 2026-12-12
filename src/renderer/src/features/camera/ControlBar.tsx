/**
 * The control bar under the Camera video (docs/ux/pages/camera.md, Video):
 * one 32px row. The state dot and word; then Mute and a volume slider; then
 * on the right the Quality dropdown (HD, SD, for cameras with `quality`),
 * Snapshot (cameras with `snapshot`; disabled until its command lands) and
 * Full screen. Outline and ghost buttons only. Hold Talk while speaking. An offline
 * camera that offers the cloud path and is not on it gets **Try Wyze cloud**
 * beside the state (`stream.path.set`, a write: the same pin as Settings,
 * Cameras, Stream path).
 *
 * `cameraSubtitle` is the topbar subtitle: "Live · LAN · 720p, 15 fps",
 * "Live · Cloud · 1080p, 20 fps", or the camera's state ("Camera off").
 */
import { Camera, Cloud, Maximize, Minimize, Volume2, VolumeX } from "lucide-react";
import { TalkButton, type TalkProps } from "./TalkButton";
import { useState } from "react";

import { affectedBy, execute, invalidate } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { CameraStatus, cameraStatus, trackWrite } from "~/components/ui/status";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "~/components/ui/select";
import { toast } from "~/components/ui/toast";
import { pathName, streamPlace, type TileLook, tryPathLabel } from "~/features/wall/cameraState";
import { formatVideo, MISSING } from "../../../../core/format";
import type { Quality, StreamStatus } from "../../../../core/model";

/** The topbar subtitle: what plays, or the state's word. */
export function cameraSubtitle(look: TileLook, stream: StreamStatus | undefined): string {
  if (look.look !== "live" && look.look !== "motion") return cameraStatus(look.look).label;
  const parts = ["Live"];
  if (stream?.state === "live") {
    const place = streamPlace(stream);
    if (place) parts.push(place);
    const video = formatVideo(stream.height, stream.fps);
    if (video !== MISSING) parts.push(video);
  }
  return parts.join(" · ");
}

const QUALITY_ITEMS = [
  { value: "hd", label: "HD" },
  { value: "sd", label: "SD" },
];

type Props = {
  talk?: TalkProps | null;
  look: TileLook;
  /** Sound can play (the picture is live). */
  playing: boolean;
  muted: boolean;
  onToggleMute: () => void;
  /** 0 to 1. */
  volume: number;
  onVolume: (v: number) => void;
  /** Null hides the Quality dropdown (a camera without `quality`). */
  quality: Quality | null;
  onQuality: (q: Quality) => void;
  /** Null hides Snapshot; `run` undefined shows it disabled with `title`. */
  snapshot: { run?: () => void; title: string } | null;
  fullscreen: boolean;
  onFullscreen: () => void;
};

export function ControlBar({ talk, look, playing, muted, onToggleMute, volume, onVolume, quality, onQuality, snapshot, fullscreen, onFullscreen }: Props) {
  const silent = muted || volume === 0;
  return (
    <div data-slot="control-bar" className="flex h-8 shrink-0 items-center gap-1.5">
      <CameraStatus state={look.look} className="text-foreground" />
      {look.tryPath && <TryPathButton camera={look.tryPath.camera} path={look.tryPath.path} />}
      <div aria-hidden className="mx-1 h-[18px] w-px bg-border" />
      <Button variant="ghost" size="icon-sm" aria-label={silent ? "Unmute" : "Mute"} aria-pressed={!silent} title={silent ? "Unmute (M)" : "Mute (M)"} onClick={onToggleMute} disabled={!playing}>
        {silent ? <VolumeX /> : <Volume2 />}
      </Button>
      <input
        type="range"
        aria-label="Volume"
        min={0}
        max={100}
        step={1}
        value={Math.round((muted ? 0 : volume) * 100)}
        disabled={!playing}
        onChange={(e) => onVolume(Number(e.target.value) / 100)}
        className="h-1 w-[90px] cursor-pointer accent-foreground disabled:cursor-default disabled:opacity-64"
      />

      <div className="ms-auto flex items-center gap-1.5">
        {talk && <TalkButton {...talk} />}
        {quality !== null && (
          <Select items={QUALITY_ITEMS} value={quality} onValueChange={(v) => (v === "hd" || v === "sd") && onQuality(v)}>
            <SelectTrigger size="tool" aria-label="Quality" title="Stream quality" className="w-[68px]">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {QUALITY_ITEMS.map((q) => (
                <SelectItem key={q.value} value={q.value}>
                  {q.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
        {snapshot && (
          <Button variant="outline" size="tool" onClick={snapshot.run} disabled={!snapshot.run} title={snapshot.title}>
            <Camera />
            Snapshot
          </Button>
        )}
        <Button variant="outline" size="icon-sm" className="size-7" aria-label={fullscreen ? "Exit full screen" : "Full screen"} title={fullscreen ? "Exit full screen" : "Full screen"} onClick={onFullscreen}>
          {fullscreen ? <Minimize className="size-3.5" /> : <Maximize className="size-3.5" />}
        </Button>
      </div>
    </div>
  );
}

/** The tooltip on Try Wyze cloud: what pinning means, in plain words. */
export const tryPathTitle = (path: string): string =>
  `Stream over ${pathName(path)} from now on. Its video goes through the internet. Change it back in Settings, Cameras.`;

/** Try Wyze cloud: pins the camera to the path (`stream.path.set`); the next status poll shows it connecting there. */
function TryPathButton({ camera, path }: { camera: string; path: string }) {
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    const res = await trackWrite(execute("stream.path.set", { camera, path }));
    setRunning(false);
    if (!res.ok) return toast.error(`Couldn't switch to ${pathName(path)}`, { detail: res.error.message });
    invalidate(affectedBy("stream.path.set"));
    toast.success(`Stream path set to ${pathName(path)}`);
  };
  return (
    <Button variant="outline" size="tool" className="ms-2" onClick={() => void run()} disabled={running} title={tryPathTitle(path)}>
      <Cloud />
      {tryPathLabel(path)}
    </Button>
  );
}
