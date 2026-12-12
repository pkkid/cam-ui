import { use, useRef, useState } from "react";
import { execute, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { Switch } from "~/components/ui/switch";
import { ChoiceSelect } from "~/features/settings/parts";
import { differences, valuesOf, type RuleValues } from "../../../../../../core/settings-groups/camera-rules";
import { useConfirm } from "../../ControlsSection";
import { DraftActions } from "../drafts";
import { QuickControls } from "../QuickControls";
import { SettingRow, UnavailableRow } from "../Rows";
import type { SettingsPageProps } from "../search";
import { describeRules, modeNames, ruleMasters, type Rules } from "./choices";
import { Matrix } from "./Matrix";

type Draft = { expected: RuleValues; value: RuleValues };

export function RulesPage({ camera, link }: SettingsPageProps) {
  const quick = use(QuickControls);
  const masters = ruleMasters(quick);
  const query = useQuery<Rules>("camera.settings.get", { camera: camera.id, group: "rules" });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failure, setFailure] = useState<string>();
  const [saving, setSaving] = useState(false);
  const { confirm, dialog } = useConfirm();
  const editor = useRef<HTMLDivElement>(null);
  const snapshot = query.data;
  const observed = snapshot && valuesOf(snapshot.fields);
  const actual = observed ?? draft?.expected;
  const refresh = async () => {
    const result = await query.refetch({ fresh: true });
    if (!result.error && !result.data?.stale) setFailure(undefined);
  };
  if (!snapshot || !actual || !camera.ruleTypes) {
    return <Card><UnavailableRow title="Event recording" loading={query.loading} retry={refresh} /></Card>;
  }

  const { motionDetection, notifications } = masters;
  const { mode, notify } = snapshot.fields;
  const writable = camera.capabilities.includes("event_rules") && !!observed &&
    Object.values(snapshot.fields).every(f => f.availability === "supported");
  const value = draft?.value ?? actual;
  const changed = draft && differences(draft.expected, actual).length > 0;
  const stale = !observed || !!query.error || snapshot.stale || !!failure;
  const pending = quick?.motionDetection.saving || quick?.notifications.saving;
  const disabled = !writable || saving || stale || !!changed || !!pending;
  const detection = link("detection");
  const alerts = link("alerts");
  const edit = (changes: Partial<RuleValues>) => {
    const expected = draft?.expected ?? actual;
    const next = { ...value, ...changes };
    setDraft(differences(expected, next).length ? { expected, value: next } : null);
  };
  const cancel = () => {
    setDraft(null);
    requestAnimationFrame(() => editor.current?.querySelector<HTMLElement>('[data-slot="switch"]:not([data-disabled])')?.focus());
  };
  const save = async () => {
    if (!draft || disabled) return;
    setSaving(true);
    const params = { camera: camera.id, ...draft };
    let result = await execute<Rules>("camera.rules.set", params);
    if (!result.ok && result.error.code === "needs_confirm") {
      const approved = await confirm({
        title: `Change event rules for ${camera.displayName}?`, effect: "write", offline: true,
        message: result.error.message, confirmLabel: "Save changes",
      });
      if (!approved) {
        setSaving(false);
        return;
      }
      result = await execute<Rules>("camera.rules.set", { ...params, confirm: true });
    }
    if (result.ok) {
      await refresh();
      setDraft(null);
    } else {
      setFailure(result.error.message);
    }
    setSaving(false);
  };

  return (
    <div ref={editor} data-slot="event-rules" tabIndex={-1} className="flex flex-col gap-5 outline-none">
      <Section title="Event recording">
        <Card className="divide-y divide-border/50">
          <SettingRow title="Motion" description={motionDetection ? "Motion detection is on." :
            motionDetection === false ? "Motion detection is off." : "Motion detection is unavailable."}>
            {detection && !motionDetection && <Button variant="link" size="sm" onClick={detection}>Detection</Button>}
            <Switch aria-label="Motion recording" checked={value.motion} disabled={disabled || !motionDetection}
              onCheckedChange={motion => edit({ motion })} />
          </SettingRow>
          <SettingRow title="Sound" description="Record events triggered by sound.">
            <Switch aria-label="Sound recording" checked={value.sound} disabled={disabled} onCheckedChange={sound => edit({ sound })} />
          </SettingRow>
          <SettingRow title="Record" description="Motion events">
            <ChoiceSelect aria-label="Recording preferences" className="w-36" value={value.mode}
              options={(mode.availability === "supported" ? mode.choices : [value.mode]).map(m => ({ value: m, label: modeNames[m] }))}
              disabled={disabled || !motionDetection || !value.motion} onValueChange={mode => edit({ mode })} />
          </SettingRow>
          {camera.guidance && (
            <SettingRow title="Schedule" description="Manage recording times in Automations.">
              <span className="text-xs text-muted-foreground">{camera.guidance.app}</span>
            </SettingRow>
          )}
        </Card>
      </Section>
      <Section title="Customize events" tools={alerts && <Button variant="link" size="sm" onClick={alerts}>Notifications</Button>}>
        <Matrix types={notify.availability === "supported" ? notify.choices : camera.ruleTypes}
          settings={masters} value={value} disabled={disabled} onChange={edit} />
        <div className="space-y-1 text-xs text-muted-foreground">
          {pending && <p role="status">Saving camera controls…</p>}
          {!writable && observed && <p>Your account can only view these rules.</p>}
          {motionDetection === false && <p>Motion recording and motion alerts are paused. Your choices are kept.</p>}
          {motionDetection && !value.motion && <p>Motion recording is off. Your Smart choices are kept.</p>}
          {motionDetection && value.motion && value.mode === "all" && <p>All motion is recorded. Your Smart choices are kept.</p>}
          <p>{notifications === false ? "Notifications are off. Your alert choices are kept." :
            notifications === null ? "Notification status is unavailable." : "Notifications are on. Alerts work independently of recording."}</p>
        </div>
      </Section>
      {stale && <Card><UnavailableRow title="Event rules" reason={failure ?? "Unavailable"} loading={query.loading} retry={refresh} /></Card>}
      {draft && <div className="space-y-1 text-xs text-muted-foreground" role="status">
        {changed && <p>The camera settings changed. Cancel to load the current rules.</p>}
        <p>{changed ? "Camera" : "Last confirmed"} · {differences(actual, value).map(k => describeRules(actual, k)).join(" · ") || "Matches this draft"}</p>
      </div>}
      {(writable || draft) && <DraftActions dirty={!!draft} saving={saving} canSave={!disabled && !query.loading} onCancel={cancel} onSave={save} />}
      {dialog}
    </div>
  );
}
