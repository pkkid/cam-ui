/**
 * Edit groups… (Settings, Cameras header tool; the wall's Group dropdown
 * opens Settings there): the wall's group names in order, added, renamed,
 * reordered and removed in one form, saved with `app.groups.set`. A renamed
 * group keeps its cameras: after the groups are saved, each of its cameras
 * is moved to the new name with `app.cameras.set` (the command alone moves
 * cameras of a group left out to no group). A removed group's cameras move to
 * no group and stay on the wall.
 */
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import { affectedBy, execute, invalidate } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import type { CameraView } from "../../../../core/model";
import { GROUP_NAME_MAX, type GroupRow, GROUPS_MAX, groupsPlan, groupsProblem } from "./logic";
import { FormDialog } from "./parts";

let nextKey = 1;
const rowsFor = (groups: ReadonlyArray<string>): GroupRow[] => groups.map((g) => ({ key: nextKey++, original: g, name: g }));

export function GroupsDialog({
  open,
  onClose,
  groups,
  cameras,
}: {
  open: boolean;
  onClose: () => void;
  groups: ReadonlyArray<string>;
  cameras: ReadonlyArray<CameraView>;
}) {
  const [rows, setRows] = useState<GroupRow[]>(() => rowsFor(groups));
  const [error, setError] = useState<string | null>(null);
  // Each opening starts from the saved groups.
  useEffect(() => {
    if (!open) return;
    setRows(rowsFor(groups));
    setError(null);
  }, [open]);

  const problem = groupsProblem(rows);
  const set = (key: number, name: string) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, name } : r)));
  const move = (i: number, by: number) =>
    setRows((rs) => {
      const next = [...rs];
      const [row] = next.splice(i, 1);
      if (row) next.splice(i + by, 0, row);
      return next;
    });
  const count = (row: GroupRow) => (row.original === null ? 0 : cameras.filter((c) => c.group === row.original).length);

  const save = async () => {
    if (problem) {
      setError(problem);
      return false;
    }
    const plan = groupsPlan(rows, cameras);
    const res = await execute("app.groups.set", { groups: plan.groups });
    if (!res.ok) {
      setError(res.error.message);
      return false;
    }
    for (const m of plan.moves) {
      const moved = await execute("app.cameras.set", { camera: m.camera, group: m.group });
      if (!moved.ok) setError(moved.error.message);
    }
    invalidate(affectedBy("app.groups.set"));
    return true;
  };

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Edit groups"
      subtitle="Groups pick which cameras the wall shows. A removed group's cameras stay on the wall in no group."
      error={error}
      canSave={problem === null}
      onSave={save}
    >
      <div className="flex flex-col gap-2">
        {rows.length === 0 && <p className="text-muted-foreground text-xs">No groups yet. Every camera shows under All cameras.</p>}
        {rows.map((row, i) => (
          <div key={row.key} className="flex items-center gap-1.5">
            <Input
              aria-label={`Group ${i + 1} name`}
              value={row.name}
              maxLength={GROUP_NAME_MAX}
              placeholder="Group name"
              onChange={(e) => {
                set(row.key, e.target.value);
                setError(null);
              }}
            />
            <span className="w-20 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
              {count(row)} {count(row) === 1 ? "camera" : "cameras"}
            </span>
            <Button variant="ghost-muted" size="icon-sm" aria-label={`Move ${row.name || "group"} up`} disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp />
            </Button>
            <Button variant="ghost-muted" size="icon-sm" aria-label={`Move ${row.name || "group"} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown />
            </Button>
            <Button variant="ghost-muted" size="icon-sm" aria-label={`Remove ${row.name || "group"}`} onClick={() => setRows((rs) => rs.filter((r) => r.key !== row.key))}>
              <Trash2 />
            </Button>
          </div>
        ))}
        <div>
          <Button
            size="sm"
            variant="outline"
            disabled={rows.length >= GROUPS_MAX}
            onClick={() => setRows((rs) => [...rs, { key: nextKey++, original: null, name: "" }])}
          >
            <Plus />
            Add group
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}
