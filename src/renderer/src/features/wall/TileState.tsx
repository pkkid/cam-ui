/**
 * What a tile shows when it has no live picture (docs/ux/overview.md#camera-states):
 *
 * - Connecting and Reconnecting: three stages on a video chip over the dimmed
 *   last frame, faded in after 150ms (never a spinner).
 * - Offline, Camera off, Waiting for the cloud, Not supported: Mesh UI's off
 *   watermark (a `text-muted-foreground` glyph and `text-foreground` words)
 *   centred in the tile, a muted line under it, for Offline the reason in
 *   smaller words (`text-2xs`, kept on small tiles too), and the state's one
 *   button: Retry (offline) or Turn on (off, a `write`).
 * - Offline on a camera that offers the cloud path and is not on it
 *   (`look.tryPath`, shared with the Camera view's control bar) also gets
 *   **Try Wyze cloud** beside Retry: `stream.path.set`, a write. Hidden
 *   while Retry runs.
 */
import { Ban, Cloud, CloudCog, CloudOff, type LucideIcon, Power, RotateCw, VideoOff } from "lucide-react";
import { useEffect, useState } from "react";

import { affectedBy, execute, invalidate } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { trackWrite } from "~/components/ui/status";
import { toast } from "~/components/ui/toast";
import { tryPathTitle } from "~/features/camera/ControlBar";
import { VideoChip } from "~/components/ui/video-chip";
import { cn } from "~/lib/utils";
import { pathName, type TileLook, tryPathLabel, type WatermarkIcon } from "./cameraState";
import type { StreamPath } from "../../../../core/model";

const ICONS: Record<WatermarkIcon, LucideIcon> = { offline: CloudOff, off: VideoOff, cloud: CloudCog, unsupported: Ban };

/** True 150ms after mount, so quick states never flash. */
function useLate(ms = 150): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return late;
}

type Props = {
  look: TileLook;
  stage?: 1 | 2 | 3;
  /** Tile width in px: small tiles drop the line under the watermark and shrink it. */
  width: number;
  onRetry?: () => void;
  retrying?: boolean;
  /** Turn on: undefined while there is no command for it (the button shows disabled). */
  onTurnOn?: () => void;
  turnOnTitle?: string;
};

export function TileState({ look, stage = 1, width, onRetry, retrying = false, onTurnOn, turnOnTitle }: Props) {
  const late = useLate();
  if (look.overlay) {
    return (
      <div className={cn("pointer-events-none absolute inset-0 grid place-items-center transition-opacity duration-300", late ? "opacity-100" : "opacity-0")}>
        <VideoChip className="h-7 max-w-full px-3 text-[13px]">
          <span className="font-medium tabular-nums">{stage}/3</span>
          <span>{stage === 1 ? look.overlay : stage === 2 ? "Opening stream…" : "Waiting for video…"}</span>
        </VideoChip>
      </div>
    );
  }
  if (!look.watermark) return null;
  const Icon = ICONS[look.watermark.icon];
  const small = width > 0 && width < 300;
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center">
      <div className="flex items-center gap-3">
        <Icon aria-hidden className={cn("shrink-0 text-muted-foreground", small ? "size-8" : "size-12")} strokeWidth={1.6} />
        <span className={cn("whitespace-nowrap font-semibold text-foreground", small ? "text-base" : "text-xl")}>{look.watermark.title}</span>
      </div>
      {look.watermark.detail && (!small || look.action === "retry") && <div className="max-w-full truncate text-muted-foreground text-xs">{look.watermark.detail}</div>}
      {look.watermark.reason && (
        <div data-slot="offline-reason" className="line-clamp-2 max-w-72 text-balance text-2xs text-muted-foreground">
          {look.watermark.reason}
        </div>
      )}
      {look.action === "retry" && (
        <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1.5">
          <Button variant="outline" size="tool" onClick={onRetry} disabled={retrying || !onRetry} title="Look the camera up again and reconnect">
            <RotateCw className={cn(retrying && "motion-safe:animate-spin")} />
            Retry
          </Button>
          {look.tryPath && !retrying && <TryPathButton camera={look.tryPath.camera} path={look.tryPath.path} />}
        </div>
      )}
      {look.action === "turn_on" && (
        <Button variant="outline" size="tool" className="mt-1.5" onClick={onTurnOn} disabled={!onTurnOn} title={turnOnTitle}>
          <Power />
          Turn on
        </Button>
      )}
    </div>
  );
}

/**
 * Pins the camera to `path` (`stream.path.set`, the same write as the Camera
 * view's Try Wyze cloud and Settings, Cameras, Stream path); the next status
 * poll shows it connecting there. True when the pin took.
 */
export async function tryPath(camera: string, path: StreamPath): Promise<boolean> {
  const res = await trackWrite(execute("stream.path.set", { camera, path }));
  if (!res.ok) {
    toast.error(`Couldn't switch to ${pathName(path)}`, { detail: res.error.message });
    return false;
  }
  invalidate(affectedBy("stream.path.set"));
  toast.success(`Stream path set to ${pathName(path)}`);
  return true;
}

function TryPathButton({ camera, path }: { camera: string; path: StreamPath }) {
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    await tryPath(camera, path);
    setRunning(false);
  };
  return (
    <Button variant="outline" size="tool" onClick={() => void run()} disabled={running} title={tryPathTitle(path)}>
      <Cloud />
      {tryPathLabel(path)}
    </Button>
  );
}
