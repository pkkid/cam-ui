/**
 * One wall tile (docs/ux/pages/wall.md, Tile; design-system.md, Video tiles):
 * the picture (PlaceholderVideo until M2's <video>), or the state in its
 * place (TileState), with chips on the one `videoChip` surface:
 *
 * - bottom left, the name chip: status dot then the name, plus "Motion" in
 *   the warning colour for 30s after an event;
 * - top left on hover, the stream badge ("HD · LAN");
 * - top right on hover and focus, the tools: Mute, Snapshot and Spotlight
 *   (each only when the camera can, and disabled until there is video and
 *   writes), then Open.
 *
 * The tile is focusable; Enter or a double-click opens Camera, right-click
 * opens the tile menu, and dragging it onto another tile swaps them. Hover
 * never changes the border; focus and a drop target show the ring outside it.
 */
import { Camera, Lightbulb, Maximize2, VolumeX } from "lucide-react";
import { type CSSProperties, type DragEvent, type KeyboardEvent, useState } from "react";

import { StatusDot, cameraStatus } from "~/components/ui/status";
import { VideoChip, VideoChipButton } from "~/components/ui/video-chip";
import { cn } from "~/lib/utils";
import type { CameraView, StreamStatus } from "../../../../core/model";
import { streamBadge, type TileLook } from "./cameraState";
import { PlaceholderVideo } from "./PlaceholderVideo";
import { TileState } from "./TileState";

/** The drag payload type: a camera id. */
export const DRAG_TYPE = "application/x-cam-ui-camera";

const LATER = "comes in a later milestone";

type Props = {
  camera: CameraView;
  stream: StreamStatus | undefined;
  look: TileLook;
  index: number;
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
  /** Another tile was dropped on this one. */
  onSwap: (fromId: string) => void;
};

export function CameraTile({ camera, stream, look, index, width, height, fill, style, onOpen, onRetry, retrying, onTurnOn, turnOnTitle, onSwap }: Props) {
  const [dropping, setDropping] = useState(false);
  const status = cameraStatus(look.look);
  const badge = streamBadge(stream);
  const can = (c: string) => camera.capabilities.includes(c as CameraView["capabilities"][number]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onOpen();
    }
  };
  const onDragStart = (e: DragEvent<HTMLDivElement>) => {
    e.dataTransfer.setData(DRAG_TYPE, camera.id);
    e.dataTransfer.effectAllowed = "move";
  };
  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE);
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!accepts(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropping(true);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    setDropping(false);
    if (!accepts(e)) return;
    e.preventDefault();
    const from = e.dataTransfer.getData(DRAG_TYPE);
    if (from && from !== camera.id) onSwap(from);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={look.label}
      data-camera={camera.id}
      data-state={look.look}
      draggable
      onDoubleClick={onOpen}
      onKeyDown={onKeyDown}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={() => setDropping(false)}
      onDragEnd={() => setDropping(false)}
      onDrop={onDrop}
      style={{ width, height, ...style }}
      className={cn(
        "group/tile relative cursor-default select-none overflow-hidden rounded-xl border border-border/60 bg-muted outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        dropping && "ring-2 ring-ring ring-offset-2 ring-offset-background",
      )}
    >
      {look.picture !== "none" && <PlaceholderVideo camera={camera} fit={fill ? "contain" : "cover"} dim={look.picture === "dim"} index={index} />}
      <TileState look={look} width={width} onRetry={onRetry} retrying={retrying} onTurnOn={onTurnOn} turnOnTitle={turnOnTitle} />

      {badge && (
        <VideoChip mono className="absolute top-2.5 left-2.5 opacity-0 transition-opacity duration-150 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100">
          {badge}
        </VideoChip>
      )}

      <div className="absolute top-2.5 right-2.5 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/tile:opacity-100 group-focus-visible/tile:opacity-100">
        <VideoChipButton aria-label="Unmute" title={`Unmute (M), audio ${LATER}`} disabled>
          <VolumeX />
        </VideoChipButton>
        {can("snapshot") && (
          <VideoChipButton aria-label="Snapshot" title={`Snapshot (S), ${LATER}`} disabled>
            <Camera />
          </VideoChipButton>
        )}
        {can("spotlight") && (
          <VideoChipButton aria-label="Spotlight" title={`Spotlight, ${LATER}`} disabled>
            <Lightbulb />
          </VideoChipButton>
        )}
        <VideoChipButton aria-label="Open" title="Open (Enter)" onClick={onOpen}>
          <Maximize2 />
        </VideoChipButton>
      </div>

      <VideoChip className="absolute bottom-2.5 left-2.5 max-w-[calc(100%-20px)]">
        {status.dot && <StatusDot tone={status.tone} />}
        <span className="truncate">{camera.displayName}</span>
        {look.motion && <span className="font-medium text-warning">Motion</span>}
      </VideoChip>
    </div>
  );
}
