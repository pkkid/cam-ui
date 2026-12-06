/**
 * A tile's right-click menu (docs/ux/pages/wall.md, Tile): Open, Snapshot,
 * Reconnect, Mute, Restart camera…, Hide from wall, Move to group. Restart
 * is the one disruptive item and asks first (the wall runs it through the
 * palette's `performRun`); the siren and power off are on Camera. Items the
 * camera cannot do are hidden; items it cannot do right now show disabled
 * with why, as the hover tools do.
 *
 * `tileActions` is the pure part: which of Snapshot, the light (Spotlight,
 * else Floodlight), Restart and Turn on a tile shows, and why each is
 * blocked. The tile, the menu and the tests share it.
 *
 * The menu is base-ui's context menu on the shared popover surface, with the
 * shared menu items (components/ui/menu.tsx), so it looks like every menu.
 */
import { ContextMenu } from "@base-ui/react/context-menu";
import { Camera, Check, EyeOff, Layers, Maximize2, RotateCcw, RotateCw, Settings, Volume2, VolumeX } from "lucide-react";
import type { ReactNode } from "react";

import { MenuItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger } from "~/components/ui/menu";
import { popoverList, popoverSurface } from "~/components/ui/popover";
import type { RunRequest } from "~/features/palette/search";
import { cn } from "~/lib/utils";
import type { CameraView } from "../../../../core/model";

/** One tile action: hidden when the camera cannot do it, else blocked with why, or null when it can run. */
export type TileAction = { shown: boolean; blocked: string | null };

/** The light a tile can switch: the spotlight, else the floodlight. */
export type TileLight = TileAction & {
  kind: "spotlight" | "floodlight";
  /** "Spotlight", "Floodlight". */
  label: string;
  /** The light's last reported state. */
  on: boolean;
};

export type TileActions = {
  snapshot: TileAction;
  light: TileLight;
  restart: TileAction;
  turnOn: TileAction;
};

/**
 * What a tile offers for its camera. `has` says whether a command is in the
 * registry. Snapshot works on an offline camera (the cloud thumbnail);
 * the light and Restart need the camera online and on. A camera with both
 * lights shows the spotlight.
 */
export function tileActions(camera: CameraView, has: (id: string) => boolean): TileActions {
  const can = (c: CameraView["capabilities"][number]) => camera.capabilities.includes(c);
  const name = camera.displayName;
  const reachable = !camera.online ? `${name} is offline` : !camera.on ? `${name} is off` : null;
  const action = (capability: CameraView["capabilities"][number], id: string, label: string, needsCamera: boolean): TileAction => {
    if (!can(capability)) return { shown: false, blocked: `${name} has no ${label.toLowerCase()}` };
    if (!has(id)) return { shown: true, blocked: `${label} is not available` };
    return { shown: true, blocked: needsCamera ? reachable : null };
  };
  const turnOn = action("power", "camera.on", "Turn on", false);
  return {
    snapshot: action("snapshot", "camera.snapshot", "Snapshot", false),
    light: tileLight(camera, action),
    restart: action("restart", "camera.restart", "Restart", true),
    // A Camera off tile always shows Turn on; without power it says why it cannot.
    turnOn: turnOn.shown ? turnOn : { shown: false, blocked: `${name} cannot be turned on from Cam UI` },
  };
}

function tileLight(camera: CameraView, action: (capability: "spotlight" | "floodlight", id: string, label: string, needsCamera: boolean) => TileAction): TileLight {
  const kind = !camera.capabilities.includes("spotlight") && camera.capabilities.includes("floodlight") ? "floodlight" : "spotlight";
  const label = kind === "spotlight" ? "Spotlight" : "Floodlight";
  return { ...action(kind, `camera.${kind}.set`, label, true), kind, label, on: camera.settings[kind] === true };
}

/** The write the light tool runs: switch the tile's light to the other state. */
export function lightWrite(camera: CameraView, light: TileLight): { id: string; params: { camera: string; on: boolean }; failure: string } {
  return {
    id: `camera.${light.kind}.set`,
    params: { camera: camera.id, on: !light.on },
    failure: `Could not change the ${light.label.toLowerCase()} on ${camera.displayName}`,
  };
}

/** Restart camera… as `performRun` runs it: the confirm names the camera; the engine's `needs_confirm` message is its text. */
export function restartRequest(camera: CameraView): RunRequest {
  const name = camera.displayName;
  return {
    id: "camera.restart",
    effect: "disruptive",
    params: { camera: camera.id },
    success: `Restarting ${name}`,
    progress: `Restarting ${name}`,
    failure: `Couldn't restart ${name}`,
    confirm: { title: `Restart ${name}?`, confirmLabel: "Restart camera" },
  };
}

export type TileMenuProps = {
  camera: CameraView;
  /** The wall's groups, in order. */
  groups: ReadonlyArray<string>;
  onOpen: () => void;
  onHide: () => void;
  onMoveToGroup: (group: string | null) => void;
  onEditGroups: () => void;
  /** From `tileActions`. */
  actions: TileActions;
  /** Why Reconnect is unavailable, or null when it can run. */
  reconnectBlocked: string | null;
  onSnapshot?: () => void;
  onReconnect?: () => void;
  /** Asks first, then restarts the camera. */
  onRestart?: () => void;
  /** Whether the tile's audio is muted, and the toggle (undefined while there is no video). */
  muted: boolean;
  onToggleMute?: () => void;
  children: ReactNode;
};

export function TileMenu({ camera, groups, onOpen, onHide, onMoveToGroup, onEditGroups, actions, reconnectBlocked, onSnapshot, onReconnect, onRestart, muted, onToggleMute, children }: TileMenuProps) {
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
            {actions.snapshot.shown && (
              <MenuItem onClick={onSnapshot} disabled={actions.snapshot.blocked !== null} title={actions.snapshot.blocked ?? undefined}>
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
            {actions.restart.shown && (
              <>
                <MenuSeparator />
                <MenuItem onClick={onRestart} disabled={actions.restart.blocked !== null} title={actions.restart.blocked ?? undefined}>
                  <RotateCcw />
                  Restart camera…
                </MenuItem>
              </>
            )}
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
