/**
 * The wall's view tools in the topbar (docs/ux/pages/wall.md, Topbar), both
 * `tool` size dropdowns: Group (All cameras, then each group with its count,
 * then "Edit groups…", which opens Settings at Cameras) and Layout (Auto,
 * 1 x 1 to 4 x 4, 1 + 5, 1 + 7, remembered per group). View state only.
 */
import { Layers, LayoutGrid } from "lucide-react";

import { Select, SelectItem, SelectPopup, SelectTrigger } from "~/components/ui/select";
import { LAYOUTS, type LayoutId, layoutDef } from "./layout";

/** The Group dropdown's value for All cameras, and for its Edit groups action. */
const ALL = "\u0000all";
const EDIT = "\u0000edit";

type Props = {
  groups: ReadonlyArray<{ name: string; count: number }>;
  /** Cameras on the wall in every group. */
  total: number;
  group: string | null;
  onGroup: (group: string | null) => void;
  onEditGroups: () => void;
  layout: LayoutId;
  onLayout: (layout: LayoutId) => void;
};

const Count = ({ n }: { n: number }) => <span className="text-muted-foreground tabular-nums">{n}</span>;

export function WallTools({ groups, total, group, onGroup, onEditGroups, layout, onLayout }: Props) {
  const current = group === null ? null : groups.find((g) => g.name === group);
  return (
    <>
      <Select
        value={group ?? ALL}
        onValueChange={(v) => {
          if (v === EDIT) onEditGroups();
          else if (typeof v === "string") onGroup(v === ALL ? null : v);
        }}
      >
        <SelectTrigger size="tool" aria-label="Group" className="gap-1.5 [&>svg:first-child]:text-muted-foreground">
          <Layers className="size-3.5" />
          <span className="truncate">{current ? current.name : "All cameras"}</span>
          <Count n={current ? current.count : total} />
        </SelectTrigger>
        <SelectPopup align="start">
          <SelectItem value={ALL}>
            <span className="flex items-center gap-3">
              <span className="flex-1">All cameras</span>
              <Count n={total} />
            </span>
          </SelectItem>
          {groups.map((g) => (
            <SelectItem key={g.name} value={g.name}>
              <span className="flex items-center gap-3">
                <span className="flex-1">{g.name}</span>
                <Count n={g.count} />
              </span>
            </SelectItem>
          ))}
          <div role="separator" className="-mx-1 my-1 h-px bg-border/60" />
          <SelectItem value={EDIT} className="text-muted-foreground">
            Edit groups…
          </SelectItem>
        </SelectPopup>
      </Select>

      <Select value={layout} onValueChange={(v) => v && onLayout(v as LayoutId)}>
        <SelectTrigger size="tool" aria-label="Layout" className="gap-1.5 [&>svg:first-child]:text-muted-foreground">
          <LayoutGrid className="size-3.5" />
          <span>{layoutDef(layout).label}</span>
        </SelectTrigger>
        <SelectPopup align="start">
          {LAYOUTS.map((l) => (
            <SelectItem key={l.id} value={l.id}>
              {l.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </>
  );
}
