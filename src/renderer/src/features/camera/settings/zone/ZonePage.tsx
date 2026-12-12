import { Eraser, Pencil, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { execute, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { Segmented } from "~/components/ui/segmented";
import { Switch } from "~/components/ui/switch";
import type { SettingsSnapshot } from "../../../../../../core/model";
import { reducesCoverage, sameZone, zoneValue, type ZoneValue } from "../../../../../../core/settings-groups/camera-zone";
import { useConfirm } from "../../ControlsSection";
import { DraftActions, useCameraDraft } from "../drafts";
import { SettingRow, UnavailableRow } from "../Rows";
import type { SettingsPageProps } from "../search";
import { usePicture, ZoneGrid } from "./Grid";

type Snapshot = SettingsSnapshot<"zone">;
type Draft = { expected: ZoneValue; enabled: boolean; mask: string; history: string[] };

export function ZonePage({ camera, overlay, link }: SettingsPageProps) {
  const query = useQuery<Snapshot>("camera.settings.get", { camera: camera.id, group: "zone" });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const [tool, setTool] = useState<"add" | "erase">("add");
  const { confirm, dialog } = useConfirm();
  const box = usePicture(overlay, camera.id);
  const section = useRef<HTMLElement>(null);
  const { refetch, data } = query;

  useEffect(() => {
    // Read the pose again on re-entry. On narrow windows keep the player in view.
    void refetch();
    const view = section.current?.closest<HTMLElement>("[data-camera-view]");
    if (view) view.scrollTop = 0;
  }, [refetch]);

  const current = data && zoneValue(data);
  const dirty = !!draft && (draft.enabled !== draft.expected.enabled || (draft.enabled && draft.mask !== draft.expected.mask));
  // The editor can temporarily lose its readable fields while a draft exists.
  useCameraDraft(dirty && !current);
  const reset = () => { setDraft(null); setFailure(""); };
  const reload = async () => {
    const result = await refetch({ fresh: true });
    const next = result.data && zoneValue(result.data);
    if (!next || result.error) return;
    // A failed save may have landed. A refresh only reads and retains a
    // still-applicable draft when nothing changed at the camera.
    if (!draft || !sameZone(next, draft.expected)) setDraft(null);
    setFailure("");
  };

  if (data?.scanning && !query.error) {
    const pan = camera.capabilities.includes("ptz_scan") && link("pan");
    return (
      <Section ref={section} title="Detection zone">
        <Card><SettingRow title="Pan Scan is on" description="The zone is off. Stop scanning, check the view and turn the zone back on to use your saved squares.">
          {pan && <Button variant="outline" size="tool" onClick={pan}>Pan &amp; tilt</Button>}
        </SettingRow></Card>
      </Section>
    );
  }

  if (!current || !data) {
    return (
      <Section ref={section} title="Detection zone">
        <Card><UnavailableRow title="Detection area" retry={reload} loading={query.loading} /></Card>
      </Section>
    );
  }

  const edit = draft ?? { expected: current, enabled: current.enabled, mask: current.mask, history: [] };
  const { enabled, history, mask, expected } = edit;
  const count = mask.split("1").length - 1;
  const stale = !sameZone(current, expected) || (camera.settings.flipped === true) !== (data.rotation === 180);
  const problem = failure || (stale ? "The camera view or zone changed. Reload before editing." : query.error ? "Could not refresh the zone." : "");
  const live = !!box && !!overlay && camera.online && camera.on;
  const ready = live && !problem && !query.loading;
  const disabled = !ready || saving;
  const undo = () => {
    if (enabled && history.length && !disabled) setDraft({ ...edit, history: history.slice(0, -1), mask: history.at(-1)! });
  };
  const update = (next: string, before: string) => {
    if (disabled || next === before) return;
    setDraft(previous => {
      const state = previous ?? edit;
      const past = state.history;
      return { ...state, mask: next, history: past.at(-1) === before ? past : [...past.slice(-79), before] };
    });
  };

  async function save() {
    const change = { enabled, mask: enabled ? mask : expected.mask, expected };
    const ask = reducesCoverage(change);
    if (ask && !await confirm({
      title: `Reduce coverage on ${camera.displayName}?`, effect: "write", offline: true,
      message: "Motion in excluded squares will no longer trigger detection.", confirmLabel: "Save zone",
    })) return;
    const video = overlay?.parentElement?.querySelector("video");
    if (!overlay?.isConnected || !video || video.paused || video.readyState < 2 || video.dataset.cameraVideo !== camera.id) return;
    setSaving(true);
    const result = await execute<Snapshot>("camera.detection_zone.set", { camera: camera.id, ...change, confirm: ask });
    if (result.ok) {
      await refetch({ fresh: true });
      reset();
    } else {
      setFailure(result.error.message);
    }
    setSaving(false);
  }

  return (
    <Section ref={section} title="Detection zone"
      tools={<span role="status" className="text-xs text-muted-foreground tabular-nums">{enabled ? `${count} / ${mask.length} active` : "Entire view"}</span>}
      onKeyDown={e => {
        if (e.key === "z" && (e.ctrlKey || e.metaKey) && !e.shiftKey) { e.preventDefault(); undo(); }
      }}>
      {overlay && createPortal(
        live && !stale && enabled && box ? <ZoneGrid columns={data.columns} rows={data.rows} box={box} mask={mask} add={tool === "add"}
          disabled={disabled} update={update} /> : <div className="absolute inset-0" />, overlay)}
      <Card className="divide-y divide-border/50">
        <SettingRow title="Use detection zone" labelId="use-zone"
          description={enabled ? "Only highlighted squares trigger motion detection." : "The entire picture is monitored. Your saved squares are kept."}>
          <Switch checked={enabled} disabled={disabled} aria-labelledby="use-zone"
            onCheckedChange={on => setDraft({ ...edit, enabled: on })} />
        </SettingRow>
        {enabled && <div className="flex flex-col gap-3 px-3.5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented aria-label="Drawing tool" value={tool} onValueChange={setTool}
              options={[{ value: "add", label: "Add", icon: Pencil, disabled }, { value: "erase", label: "Erase", icon: Eraser, disabled }]} />
            <Button variant="outline" size="tool" disabled={disabled || !history.length} onClick={undo}><Undo2 /> Undo</Button>
          </div>
          <p className="text-xs text-muted-foreground">Drag on the video to edit. Use the arrow keys to move and Space to toggle a square.</p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="tool" disabled={disabled || count === mask.length} onClick={() => update("1".repeat(mask.length), mask)}>Select all</Button>
            <Button variant="outline" size="tool" disabled={disabled || !count} onClick={() => update("0".repeat(mask.length), mask)}>Clear</Button>
          </div>
        </div>}
      </Card>
      {problem ? <Card><SettingRow title="Check detection zone" description={<span role="alert">{problem}</span>}>
        <Button variant="outline" size="tool" disabled={query.loading || saving} onClick={reload}>Reload</Button>
      </SettingRow></Card> : !ready ? <p role="status" className="text-xs text-muted-foreground">Live video is needed to edit the zone.</p>
        : enabled && !count && <p role="alert" className="text-xs text-warning-foreground">Select at least one square to save the zone.</p>}
      <DraftActions dirty={dirty} saving={saving} canSave={ready && (!enabled || count > 0)} onCancel={() => { reset(); if (problem) void refetch({ fresh: true }); }} onSave={save} />
      {dialog}
    </Section>
  );
}
