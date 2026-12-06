/**
 * Snapshot from the window (wall tools, the tile menu, `S`, the Camera
 * view): runs `camera.snapshot`, which grabs the frame from this window's
 * own playing `<video>` at full quality (src/main/snapshot.ts) or, when the
 * camera is not playing, takes the brand's cloud thumbnail, and saves it to
 * the snapshot folder. The toast says where the file went; a thumbnail says
 * how old it is. The renderer never holds or saves the picture itself.
 *
 *   const snapshot = useSnapshot();
 *   <Button onClick={() => snapshot(camera)}>Snapshot</Button>
 */
import { useCallback } from "react";

import { formatRelative } from "../../../../core/format";
import type { SavedSnapshot } from "../../../../core/commands/snapshot";
import type { ExecuteResult } from "../../../../shared/types";
import { execute } from "~/app/useCommand";
import { toast } from "~/components/ui/toast";

/** The toast for one finished snapshot. Pure, for tests. */
export function snapshotToast(name: string, res: ExecuteResult<SavedSnapshot>, now: number): { kind: "success" | "error"; title: string; detail?: string } {
  if (!res.ok) return { kind: "error", title: `Couldn't take a snapshot of ${name}`, detail: res.error.message };
  const { path, source, takenAt } = res.result;
  const detail = source === "thumbnail" ? `Cloud thumbnail, taken ${formatRelative(takenAt, now)}. ${path}` : path;
  return { kind: "success", title: "Saved snapshot", detail };
}

/** Takes and saves a snapshot of a camera, with its toast. Resolves to the result. */
export async function takeSnapshot(camera: { id: string; displayName: string }): Promise<ExecuteResult<SavedSnapshot>> {
  const res = await execute<SavedSnapshot>("camera.snapshot", { camera: camera.id });
  const t = snapshotToast(camera.displayName, res, Date.now());
  if (t.kind === "error") toast.error(t.title, t.detail ? { detail: t.detail } : {});
  else toast.success(t.title, t.detail ? { detail: t.detail } : {});
  return res;
}

export function useSnapshot(): (camera: { id: string; displayName: string }) => Promise<ExecuteResult<SavedSnapshot>> {
  return useCallback((camera) => takeSnapshot(camera), []);
}
