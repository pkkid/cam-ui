/**
 * Settings, Cameras (docs/ux/pages/settings.md, section 3): one row per
 * camera in wall order (`camera.list`, hidden cameras included) with a drag
 * handle, status dot, name, model muted, group dropdown, Show on wall switch
 * and a row menu (Rename…, Move up, Move down, Stream path, Reconnect).
 * Header tools: **Edit groups…** and **Re-import from <brand>**
 * (`camera.import`; the brand's label comes from `account.get`, so the
 * button never names a brand itself). Re-import is disabled while no
 * account is signed in, or while the engine does not offer `camera.import`.
 *
 * Every change is `app.cameras.set` (local to this computer, never sent to
 * the brand): group, hidden, a local name, and the wall order. A drag (or
 * Move up and down) gives every camera whose place changed its new index as
 * `order`, so the order is explicit from then on and survives a restart.
 * Stream path (`stream.path.set`: Auto or a path the camera offers, in
 * people's words, the cloud path noting it goes through the internet; kept
 * on this computer) shows only for cameras with `stream_path`; Reconnect
 * (`stream.restart`) is disabled while the camera is off or offline.
 */
import { Check, Download, Ellipsis, GripVertical, Layers } from "lucide-react";
import { type DragEvent, useEffect, useState } from "react";

import { affectedBy, execute, invalidate, useCommands, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Empty, Section } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger, MenuTrigger } from "~/components/ui/menu";
import { cameraStatus, StatusDot } from "~/components/ui/status";
import { Switch } from "~/components/ui/switch";
import { toast } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import type { AccountSummary, AppSettings, CameraView } from "../../../../core/model";
import { GroupsDialog } from "./GroupsDialog";
import { camerasSummary, LATER, moveItem, orderWrites, pathChoiceLabel, pathChoices } from "./logic";
import { ChoiceSelect, FormDialog, useSettingsWrite } from "./parts";

const NO_GROUP = "__none";

/** Saves a new wall order: one `app.cameras.set` per camera that moved, then one refetch. */
async function saveOrder(cameras: ReadonlyArray<CameraView>, ids: ReadonlyArray<string>): Promise<void> {
  const writes = orderWrites(cameras, ids);
  if (writes.length === 0) return;
  for (const w of writes) {
    const res = await execute("app.cameras.set", w);
    if (!res.ok) {
      toast.error("Couldn't change the wall order", { detail: res.error.message });
      break;
    }
  }
  invalidate(affectedBy("app.cameras.set"));
}

export type Reimport = { label: string; params: { brand?: string }; blocked: string | null };

/**
 * The Re-import button: "Re-import from Wyze" with one signed-in account
 * (`brand` passed), "Re-import cameras" with several (every brand). Blocked,
 * with the reason as its tooltip, when nothing is signed in or the engine
 * does not offer `camera.import`.
 */
export function reimportButton(accounts: ReadonlyArray<AccountSummary> | undefined, offered: boolean): Reimport {
  const signedIn = (accounts ?? []).filter((a) => a.signedIn);
  const one = signedIn.length === 1 ? signedIn[0] : undefined;
  const label = one ? `Re-import from ${one.label}` : "Re-import cameras";
  const params = one ? { brand: one.brand } : {};
  const blocked = !offered ? LATER("M3.7", "Re-importing cameras") : signedIn.length === 0 ? "Sign in to a camera account first" : null;
  return { label, params, blocked };
}

/** Runs `camera.import` and refetches everything it can change (cameras, streams, the account's count). */
async function reimport(r: Reimport): Promise<void> {
  const res = await execute("camera.import", r.params);
  if (!res.ok) {
    toast.error("Couldn't re-import the cameras", { detail: res.error.message });
    return;
  }
  invalidate();
  toast.success("Cameras re-imported");
}

export function CamerasSection({ id }: { id?: string }) {
  const list = useQuery<CameraView[]>("camera.list", undefined, { poll: true });
  const settings = useQuery<AppSettings>("app.settings.get");
  const cameras = list.data ?? [];
  const groups = settings.data?.groups ?? [];
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [renaming, setRenaming] = useState<CameraView | null>(null);
  const accounts = useQuery<AccountSummary[]>("account.get");
  const commands = useCommands();
  const reimporter = reimportButton(accounts.data, commands?.some((c) => c.id === "camera.import") === true);
  const [importing, setImporting] = useState(false);

  // The order on screen: the wall order, or the one being dragged.
  const [ids, setIds] = useState<string[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const key = cameras.map((c) => c.id).join(",");
  useEffect(() => {
    if (!dragging) setIds(cameras.map((c) => c.id));
  }, [key, dragging]);
  const shown = ids.flatMap((cid) => cameras.find((c) => c.id === cid) ?? []);
  const rows = shown.length === cameras.length ? shown : cameras;

  const commit = (next: ReadonlyArray<string>) => {
    setIds([...next]);
    void saveOrder(cameras, next);
  };
  const moveBy = (cid: string, by: number) => {
    const order = rows.map((c) => c.id);
    const from = order.indexOf(cid);
    commit(moveItem(order, from, from + by));
  };

  const onDragOver = (e: DragEvent, over: string) => {
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (over === dragging) return;
    setIds((cur) => moveItem(cur, cur.indexOf(dragging), cur.indexOf(over)));
  };
  const endDrag = (drop: boolean) => {
    setDragging(null);
    setArmed(null);
    if (drop) commit(ids);
    else setIds(cameras.map((c) => c.id));
  };

  return (
    <Section
      id={id}
      title="Cameras"
      description={list.data ? camerasSummary(cameras, groups.length) : "-"}
      className="gap-[15px]"
      tools={
        <>
          <Button variant="outline" onClick={() => setGroupsOpen(true)} disabled={!settings.data}>
            <Layers />
            Edit groups…
          </Button>
          <span title={reimporter.blocked ?? undefined} className="inline-flex">
            <Button
              variant="outline"
              disabled={reimporter.blocked !== null || importing}
              onClick={() => {
                setImporting(true);
                void reimport(reimporter).finally(() => setImporting(false));
              }}
            >
              <Download />
              {importing ? "Re-importing…" : reimporter.label}
            </Button>
          </span>
        </>
      }
    >
      <Card className={cn("divide-y divide-border/50", list.fading && "opacity-40")}>
        {list.data && cameras.length === 0 && <Empty>No cameras in this account yet.</Empty>}
        {!list.data && list.error && <Empty>{list.error.message}</Empty>}
        {rows.map((camera, i) => (
          <CameraRow
            key={camera.id}
            camera={camera}
            groups={groups}
            first={i === 0}
            last={i === rows.length - 1}
            dragging={dragging === camera.id}
            draggable={armed === camera.id}
            onArm={() => setArmed(camera.id)}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", camera.id);
              setDragging(camera.id);
            }}
            onDragOver={(e) => onDragOver(e, camera.id)}
            // Accepting the drop makes dragend report "move"; dragend saves it.
            onDrop={(e) => e.preventDefault()}
            onDragEnd={(e) => dragging && endDrag(e.dataTransfer.dropEffect === "move")}
            onMove={(by) => moveBy(camera.id, by)}
            onRename={() => setRenaming(camera)}
          />
        ))}
      </Card>
      <GroupsDialog open={groupsOpen} onClose={() => setGroupsOpen(false)} groups={groups} cameras={cameras} />
      <RenameDialog camera={renaming} onClose={() => setRenaming(null)} />
    </Section>
  );
}

function CameraRow({
  camera,
  groups,
  first,
  last,
  dragging,
  draggable,
  onArm,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onMove,
  onRename,
}: {
  camera: CameraView;
  groups: ReadonlyArray<string>;
  first: boolean;
  last: boolean;
  dragging: boolean;
  draggable: boolean;
  onArm: () => void;
  onDragStart: (e: DragEvent) => void;
  onDragOver: (e: DragEvent) => void;
  onDrop: (e: DragEvent) => void;
  onDragEnd: (e: DragEvent) => void;
  onMove: (by: number) => void;
  onRename: () => void;
}) {
  const write = useSettingsWrite<{ camera: string; group?: string | null; hidden?: boolean }>("app.cameras.set", `Couldn't change ${camera.displayName}`);
  const setPath = useSettingsWrite<{ camera: string; path: string }>("stream.path.set", `Couldn't change ${camera.displayName}'s stream path`);
  const reconnect = useSettingsWrite<{ camera: string }>("stream.restart", `Couldn't reconnect ${camera.displayName}`);
  const paths = pathChoices(camera);
  const override = camera.path.override;
  const idle = camera.state === "off" || camera.state === "offline";
  const look = cameraStatus(camera.state);
  const options = [{ value: NO_GROUP, label: "No group" }, ...groups.map((g) => ({ value: g, label: g }))];
  const detail = camera.localName ? `${camera.modelName} · named ${camera.name} in the account` : camera.modelName;
  return (
    <div
      data-slot="camera-row"
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={cn("flex min-h-[52px] items-center gap-3.5 px-4 py-2.5", dragging && "bg-accent/30 opacity-70")}
    >
      <span
        aria-hidden
        title="Drag to reorder"
        onPointerDown={onArm}
        className="-ms-1 grid size-5 shrink-0 cursor-grab place-items-center text-muted-foreground/70 hover:text-foreground active:cursor-grabbing"
      >
        <GripVertical className="size-4" />
      </span>
      <span title={look.label} className="flex shrink-0">
        <StatusDot tone={look.tone} className="size-2" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium text-foreground text-sm">{camera.displayName}</span>
        <span className="truncate text-muted-foreground text-xs">{detail}</span>
      </div>
      <ChoiceSelect
        aria-label={`Group for ${camera.displayName}`}
        className="w-32"
        value={camera.group ?? NO_GROUP}
        options={options}
        disabled={write.running}
        onValueChange={(v) => {
          const group = v === NO_GROUP ? null : v;
          if (group !== camera.group) void write.run({ camera: camera.id, group }, group ? `${camera.displayName} is in ${group}` : `${camera.displayName} is in no group`);
        }}
      />
      <span className="flex shrink-0 items-center gap-2">
        <span className="text-muted-foreground text-xs">Show on wall</span>
        <Switch
          checked={!camera.hidden}
          aria-label={`Show ${camera.displayName} on the wall`}
          disabled={write.running}
          onCheckedChange={(on) => void write.run({ camera: camera.id, hidden: !on }, on ? `${camera.displayName} is on the wall` : `${camera.displayName} is hidden from the wall`)}
        />
      </span>
      <Menu>
        <MenuTrigger
          aria-label={`Options for ${camera.displayName}`}
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted"
        >
          <Ellipsis className="size-4" />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={onRename}>Rename…</MenuItem>
          <MenuItem disabled={first} onClick={() => onMove(-1)}>
            Move up
          </MenuItem>
          <MenuItem disabled={last} onClick={() => onMove(1)}>
            Move down
          </MenuItem>
          <MenuSeparator />
          {paths && (
            <MenuSub>
              <MenuSubTrigger disabled={setPath.running}>{pathChoiceLabel(override)}</MenuSubTrigger>
              <MenuSubPopup>
                {paths.map(({ path: p, label, note }) => (
                  <MenuItem
                    key={p ?? "auto"}
                    onClick={() => {
                      if (p !== override) void setPath.run({ camera: camera.id, path: p ?? "auto" }, p === null ? `${camera.displayName} streams over its usual path` : `${camera.displayName} streams over ${label}`);
                    }}
                  >
                    <Check className={cn("self-start", p === override ? "opacity-100" : "opacity-0")} />
                    <span className="flex flex-col">
                      <span>{label}</span>
                      {note && <span className="text-muted-foreground text-xs">{note}</span>}
                    </span>
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          )}
          <MenuItem
            disabled={idle || reconnect.running}
            title={idle ? `${camera.displayName} is ${camera.state === "off" ? "off" : "offline"}` : undefined}
            onClick={() => void reconnect.run({ camera: camera.id }, `Reconnecting ${camera.displayName}`)}
          >
            Reconnect
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

/** Rename…: a local name for this computer (`app.cameras.set {name}`); empty goes back to the account's name. */
function RenameDialog({ camera, onClose }: { camera: CameraView | null; onClose: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Keep the last camera while the dialog animates out.
  const [shown, setShown] = useState<CameraView | null>(camera);
  useEffect(() => {
    if (!camera) return;
    setShown(camera);
    setName(camera.localName ?? camera.name);
    setError(null);
  }, [camera]);

  const save = async () => {
    if (!shown) return false;
    const trimmed = name.trim();
    const local = trimmed === shown.name ? null : trimmed || null;
    const res = await execute("app.cameras.set", { camera: shown.id, name: local });
    if (!res.ok) {
      setError(res.error.message);
      return false;
    }
    invalidate(affectedBy("app.cameras.set"));
    toast.success(local ? `Renamed to ${local}` : `${shown.name} uses its account name`);
    return true;
  };

  return (
    <FormDialog
      open={camera !== null}
      onClose={onClose}
      title={`Rename ${shown?.displayName ?? "camera"}`}
      subtitle={`A name for this computer only. Leave it empty to use the account's name, ${shown?.name ?? ""}.`}
      error={error}
      onSave={save}
    >
      <Input
        aria-label="Camera name"
        autoFocus
        value={name}
        maxLength={64}
        placeholder={shown?.name}
        onChange={(e) => {
          setName(e.target.value);
          setError(null);
        }}
      />
    </FormDialog>
  );
}
