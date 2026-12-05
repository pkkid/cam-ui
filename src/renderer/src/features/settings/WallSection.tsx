/**
 * Settings, Wall (docs/ux/pages/settings.md, section 2): how the wall looks
 * on this computer. Pure view state, like themes and shortcuts: kept in
 * localStorage (`cam-ui:wall-settings:v1`), never a command. The Wall reads it with
 * `useWallPrefs()`; a layout picked on the wall for a group wins over
 * Default layout.
 *
 * Snapshot folder is the one app setting here (`settings.json`, set with
 * `app.snapshots.dir.set`); it shows disabled until snapshots land in M4.
 */
import { useSyncExternalStore } from "react";

import { useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import type { AppSettings, Quality } from "../../../../core/model";
import { LATER, parseWallPrefs, WALL_LAYOUTS, type WallPrefs, wallSummary } from "./logic";
import { ChoiceSelect, Group, Row } from "./parts";

export { DEFAULT_WALL_PREFS, WALL_LAYOUTS, type WallLayout, type WallPrefs } from "./logic";

const QUALITIES: ReadonlyArray<{ value: Quality; label: string }> = [
  { value: "sd", label: "SD" },
  { value: "hd", label: "HD" },
];

const KEY = "cam-ui:wall-settings:v1";

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

let prefs: WallPrefs = parseWallPrefs(storage()?.getItem(KEY) ?? null);
const listeners = new Set<() => void>();

export const getWallPrefs = (): WallPrefs => prefs;

/** Changes wall prefs on this computer and tells every reader. */
export function setWallPrefs(patch: Partial<WallPrefs>): void {
  prefs = parseWallPrefs(JSON.stringify({ ...prefs, ...patch }));
  try {
    storage()?.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage full or blocked: keep the change for this session.
  }
  listeners.forEach((l) => l());
}

export function useWallPrefs(): WallPrefs {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    getWallPrefs,
  );
}

export function WallSection({ id }: { id?: string }) {
  const p = useWallPrefs();
  const settings = useQuery<AppSettings>("app.settings.get");
  const folder = settings.data?.snapshotDir ?? null;
  return (
    <Group id={id} title="Wall" description={wallSummary(p)}>
      <Row
        title="Default layout"
        description="Each group remembers the layout you pick on the wall"
        control={<ChoiceSelect aria-label="Default layout" value={p.layout} options={WALL_LAYOUTS} onValueChange={(layout) => setWallPrefs({ layout })} />}
      />
      <Row title="Show camera names" control={<Switch checked={p.showNames} aria-label="Show camera names" onCheckedChange={(showNames) => setWallPrefs({ showNames })} />} />
      <Row
        title="Show stream badge on hover"
        description='Quality, stream path and route, such as "HD · LAN"'
        control={<Switch checked={p.showBadge} aria-label="Show stream badge on hover" onCheckedChange={(showBadge) => setWallPrefs({ showBadge })} />}
      />
      <Row
        title="Quality for small tiles"
        description="Tiles under about 480px wide"
        control={<ChoiceSelect aria-label="Quality for small tiles" value={p.smallQuality} options={QUALITIES} onValueChange={(smallQuality) => setWallPrefs({ smallQuality })} />}
      />
      <Row
        title="Keep streams running in the background"
        description="Off: streams stop 30s after the window is hidden"
        control={<Switch checked={p.keepStreams} aria-label="Keep streams running in the background" onCheckedChange={(keepStreams) => setWallPrefs({ keepStreams })} />}
      />
      <Row
        title="Snapshot folder"
        description={<span className={folder ? "font-mono" : undefined}>{folder ?? "Not chosen yet"}</span>}
        control={
          <span title={LATER("M4", "Snapshots")} className="inline-flex">
            <Button size="sm" variant="outline" disabled>
              Change…
            </Button>
          </span>
        }
      />
    </Group>
  );
}
