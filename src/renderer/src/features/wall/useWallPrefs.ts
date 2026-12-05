/**
 * The wall's view state, all on this computer (localStorage), never a command:
 *
 * - the wall's own (`cam-ui:wall:v1`, layout.ts): the group shown and the
 *   layout picked per group;
 * - the Wall options from Settings (`cam-ui:wall-settings:v1`,
 *   settings/WallSection.tsx): default layout, show names, stream badge,
 *   quality for small tiles, keep streams in the background.
 *
 * A layout picked on the wall for a group wins over the default layout.
 */
import { useCallback, useState } from "react";

import { useWallPrefs as useWallSettings, type WallPrefs as WallSettings } from "~/features/settings/WallSection";
import { ALL_GROUPS, DEFAULT_WALL_PREFS, type LayoutId, parseWallPrefs, WALL_STORAGE_KEY, type WallPrefs } from "./layout";

export type { WallSettings };

function readPrefs(): WallPrefs {
  try {
    return parseWallPrefs(localStorage.getItem(WALL_STORAGE_KEY));
  } catch {
    return DEFAULT_WALL_PREFS;
  }
}

/** The group's layout: the one picked on the wall, else Settings' default layout. */
export const layoutOf = (prefs: WallPrefs, settings: Pick<WallSettings, "layout">, group: string | null): LayoutId => prefs.layouts[group ?? ALL_GROUPS] ?? settings.layout;

export function useWallPrefs(): { prefs: WallPrefs; setPrefs: (next: WallPrefs) => void; settings: WallSettings } {
  const [prefs, setState] = useState<WallPrefs>(readPrefs);
  const settings = useWallSettings();
  const setPrefs = useCallback((next: WallPrefs) => {
    setState(next);
    try {
      localStorage.setItem(WALL_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // View state only: a wall that forgets its layout still works.
    }
  }, []);
  return { prefs, setPrefs, settings };
}
