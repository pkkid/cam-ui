/**
 * A tile's right-click menu (docs/ux/pages/wall.md, Tile): Open, Snapshot,
 * Reconnect, Mute, Hide from wall, Move to group. Nothing disruptive lives
 * here; the siren and power are on Camera. Items whose command or capability
 * is missing show disabled with why, as the hover tools do.
 *
 * The menu is base-ui's context menu on the shared popover surface, with the
 * shared menu items (components/ui/menu.tsx), so it looks like every menu.
 */
import { ContextMenu } from "@base-ui/react/context-menu";
import { Camera, Check, EyeOff, Layers, Maximize2, RotateCw, Settings, Volume2, VolumeX } from "lucide-react";
import type { ReactNode } from "react";

import { MenuItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger } from "~/components/ui/menu";
import { popoverList, popoverSurface } from "~/components/ui/popover";
import { cn } from "~/lib/utils";
import type { CameraView } from "../../../../core/model";

export type TileMenuProps = {
  camera: CameraView;
  /** The wall's groups, in order. */
  groups: ReadonlyArray<string>;
  onOpen: () => void;
  onHide: () => void;
  onMoveToGroup: (group: string | null) => void;
  onEditGroups: () => void;
  /** Why Snapshot is unavailable, or null when it can run. */
  snapshotBlocked: string | null;
  /** Why Reconnect is unavailable, or null when it can run. */
  reconnectBlocked: string | null;
  onSnapshot?: () => void;
  onReconnect?: () => void;
  /** Whether the tile's audio is muted, and the toggle (undefined while there is no video). */
  muted: boolean;
  onToggleMute?: () => void;
  children: ReactNode;
};

export function TileMenu({ camera, groups, onOpen, onHide, onMoveToGroup, onEditGroups, snapshotBlocked, reconnectBlocked, onSnapshot, onReconnect, muted, onToggleMute, children }: TileMenuProps) {
  return (
    <ContextMenu.Root>
      {/* `contents`: the tile itself stays the grid item; the trigger only listens for the right click. */}
      <ContextMenu.Trigger className="contents">{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50">
          <ContextMenu.Popup className={cn("no-drag", popoverSurface, popoverList)} aria-label={`${camera.displayName} menu`}>
            <MenuItem onClick={onOpen}>
              <Maximize2 />
              Open
            </MenuItem>
            {camera.capabilities.includes("snapshot") && (
              <MenuItem onClick={onSnapshot} disabled={snapshotBlocked !== null} title={snapshotBlocked ?? undefined}>
                <Camera />
                Snapshot
              </MenuItem>
            )}
            <MenuItem onClick={onReconnect} disabled={reconnectBlocked !== null} title={reconnectBlocked ?? undefined}>
              <RotateCw />
              Reconnect
            </MenuItem>
            <MenuItem onClick={onToggleMute} disabled={!onToggleMute} title={onToggleMute ? undefined : "No video playing"}>
              {muted ? <VolumeX /> : <Volume2 />}
              {muted ? "Unmute" : "Mute"}
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={onHide}>
              <EyeOff />
              Hide from wall
            </MenuItem>
            <MenuSub>
              <MenuSubTrigger>
                <Layers />
                Move to group
              </MenuSubTrigger>
              <MenuSubPopup>
                {groups.map((g) => (
                  <MenuItem key={g} onClick={() => onMoveToGroup(g)}>
                    <Check className={cn(camera.group === g ? "opacity-100" : "opacity-0")} />
                    {g}
                  </MenuItem>
                ))}
                <MenuItem onClick={() => onMoveToGroup(null)}>
                  <Check className={cn(camera.group === null ? "opacity-100" : "opacity-0")} />
                  No group
                </MenuItem>
                <MenuSeparator />
                <MenuItem onClick={onEditGroups}>
                  <Settings />
                  Edit groups…
                </MenuItem>
              </MenuSubPopup>
            </MenuSub>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
