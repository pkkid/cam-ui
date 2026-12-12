import { useEffect, useRef, useState } from "react";
import { execute, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { Switch } from "~/components/ui/switch";
import { ChoiceSelect } from "~/features/settings/parts";
import type { PanSnapshot } from "../../../../../../core/settings-groups/camera-pan";
import { isVisible } from "../../../../../../core/settings-groups/field";
import { useConfirm } from "../../ControlsSection";
import { DraftActions, useCameraDraft } from "../drafts";
import { FieldRow, SettingRow, UnavailableRow } from "../Rows";
import type { SettingsPageProps } from "../search";

export function PanPage({ camera, link }: SettingsPageProps) {
  const { data, error, loading, refetch } = useQuery<PanSnapshot>("camera.settings.get", { camera: camera.id, group: "pan" });
  const { confirm, dialog } = useConfirm();
  const [draft, setDraft] = useState<{ speed: number; expected: string }>();
  const [failure, setFailure] = useState("");
  const [saving, setSaving] = useState(false);
  const [requested, setRequested] = useState(false);
  const running = useRef(false);
  useEffect(() => { void refetch(); }, [refetch]);
  const available = data && !data.stale && !error;
  useCameraDraft(!!draft && !available);

  async function reload() {
    const next = await refetch({ fresh: true });
    if (next.error || !next.data || next.data.stale) return;
    if (draft?.expected !== next.data.revision) setDraft(undefined);
    setFailure("");
  }

  async function save(id: string, values: Record<string, unknown>, action?: string) {
    if (!data || running.current || loading || failure) return;
    running.current = true;
    setRequested(false);
    const params = { camera: camera.id, expected: draft?.expected ?? data.revision, ...values };
    try {
      if (!action) setSaving(true);
      let result = await execute(id, params);
      if (!result.ok && result.error.code === "needs_confirm" && action) {
        if (!await confirm({ title: `${action} on ${camera.displayName}?`, effect: "write", offline: true,
          message: result.error.message, confirmLabel: action })) return;
        setSaving(true);
        result = await execute(id, { ...params, confirm: true });
      }
      if (!result.ok) {
        setFailure(result.error.message);
        return;
      }
      setDraft(undefined);
      setRequested(id === "camera.ptz.reset");
      await refetch({ fresh: true });
    } finally {
      running.current = false;
      setSaving(false);
    }
  }

  if (!available) return <Card><UnavailableRow title="Motor controls" loading={loading} retry={reload} /></Card>;
  const { tracking, scan, speed, home, waypoints } = data.fields;
  const stale = draft && draft.expected !== data.revision;
  const problem = failure || (stale ? "Pan settings changed. Reload before editing." : "");
  const busy = loading || saving || !!problem || !camera.online || !camera.on;
  const disabled = busy || !!draft;
  const zone = link("zone");
  const scanning = "value" in scan && scan.value;
  const motor = [tracking, scan, speed, home].some(isVisible) || data.reset || !!draft || !!problem;

  return (
    <>
      {motor && <Section title="Motor controls" tools={<span role="status" className="text-xs text-muted-foreground">{saving ? "Saving…" : requested ? "Reset requested" : ""}</span>}>
        <Card className="divide-y divide-border/50">
          <FieldRow title="Track motion" description="Follow movement in view." field={tracking} retry={reload}>
            {field => <Switch aria-label="Track motion" checked={field.value} disabled={disabled}
              onCheckedChange={enabled => void save("camera.ptz_tracking.set", { enabled })} />}
          </FieldRow>
          <FieldRow title="Pan Scan" field={scan} retry={reload}
            description={scanning ? "Visiting waypoints. The detection zone is off." : "Cycle through waypoints. This turns off the detection zone."}>
            {field => <Switch aria-label="Pan Scan" checked={field.value} disabled={disabled}
              onCheckedChange={enabled => void save("camera.ptz_scan.set", { enabled }, enabled ? "Start Pan Scan" : "Stop Pan Scan")} />}
          </FieldRow>
          {!scanning && data.zoneEnabled === false && zone && (
            <SettingRow title="Detection zone is off" description="Check the view before using your saved squares.">
              <Button variant="outline" size="tool" onClick={zone}>Review zone</Button>
            </SettingRow>
          )}
          <FieldRow title="Home position" field={home} retry={reload}>
            {field => <ChoiceSelect aria-label="Choose Home position" className="w-28" value={field.value} disabled={disabled}
              options={field.choices.map(value => ({ value, label: value }))}
              onValueChange={position => void save("camera.ptz_home_position.set", { position })} />}
          </FieldRow>
          <FieldRow title="Rotation speed" field={speed} retry={reload}>
            {field => <div className="flex items-center gap-2">
              <input type="range" aria-label="Rotation speed" className="h-1 w-28 cursor-pointer accent-foreground disabled:cursor-default disabled:opacity-64" min={field.min} max={field.max}
                step={field.step} disabled={busy} value={draft?.speed ?? field.value}
                onChange={e => {
                  const speed = e.currentTarget.valueAsNumber;
                  setDraft(speed === field.value ? undefined : { speed, expected: data.revision });
                }} />
              <span className="text-sm tabular-nums">{draft?.speed ?? field.value}</span>
            </div>}
          </FieldRow>
          {draft && <div className="px-3.5 py-2.5">
            <DraftActions dirty saving={saving} canSave={!busy} onCancel={() => setDraft(undefined)}
              onSave={() => void save("camera.ptz_speed.set", { speed: draft.speed })} />
          </div>}
          {data.reset && <SettingRow title="Reset position" description="Return to the default angle.">
            <Button variant="outline" size="tool" disabled={disabled}
              onClick={() => void save("camera.ptz.reset", {}, "Reset position")}>Reset…</Button>
          </SettingRow>}
        </Card>
        {problem && <Card><SettingRow title="Check Pan settings" description={<span role="alert">{problem}</span>}>
          <Button variant="outline" size="tool" disabled={loading || saving} onClick={reload}>Reload</Button>
        </SettingRow></Card>}
      </Section>}
      {isVisible(waypoints) && <Section title="Waypoints">
        <Card className="divide-y divide-border/50">
          {"value" in waypoints ? waypoints.value.map((name, i) => (
            <SettingRow key={name} title={`Position ${i + 1}`}><span className="text-sm text-muted-foreground">{name}</span></SettingRow>
          )) : <UnavailableRow title="Waypoints" retry={reload} loading={loading} />}
          {camera.guidance && <SettingRow title="Edit waypoints" description={`Set angles and scan order in the ${camera.guidance.app}.`}>{null}</SettingRow>}
        </Card>
      </Section>}
      {dialog}
    </>
  );
}
