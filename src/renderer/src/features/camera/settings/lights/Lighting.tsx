import { Activity, Car, Dog, Package, ScanFace, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { execute, mountQuery, useQuery } from "~/app/useCommand";
import { Card, Section } from "~/components/ui/card";
import { Checkbox } from "~/components/ui/checkbox";
import { Switch } from "~/components/ui/switch";
import { ChoiceSelect } from "~/features/settings/parts";
import type { CameraView, SettingsSnapshot } from "../../../../../../core/model";
import { currentPolicy, samePolicy, type LightPolicy, type PolicyFields } from "../../../../../../core/settings-groups/camera-lights";
import { useConfirm } from "../../ControlsSection";
import { DraftActions } from "../drafts";
import { SettingRow, UnavailableRow } from "../Rows";

const events = {
  person: ["Person", UserRound], friendly_face: ["Friendly faces", ScanFace], pet: ["Pet", Dog],
  vehicle: ["Vehicle", Car], package: ["Package", Package], other_motion: ["Other motion", Activity],
} as const;
const labels = { low: "Low", high: "High", auto: "Auto", manual: "Manual", all_motion: "All motion", smart: "Smart events", custom: "Custom" };
const option = <T extends keyof typeof labels>(value: T) => ({ value, label: labels[value] });

function summary(policy: LightPolicy) {
  const trigger = policy.trigger === "custom" ? policy.custom.map(t => events[t][0]).join(", ") : labels[policy.trigger];
  return [labels[policy.brightness], labels[policy.mode], policy.mode === "auto" && trigger,
    policy.ambient !== undefined && (policy.ambient ? "Ambient on" : "Ambient off")].filter(Boolean).join(" · ");
}

export function PolicyRows({ fields, value, disabled, edit }: {
  fields: PolicyFields;
  value: LightPolicy;
  disabled: boolean;
  edit: (patch: Partial<LightPolicy>) => void;
}) {
  const { brightness, mode, trigger, custom, ambient } = fields;
  if (brightness.availability !== "supported" || mode.availability !== "supported" || trigger.availability !== "supported") return null;
  return (
    <>
      <Section title="Light settings">
        <Card className="divide-y divide-border/50">
          <SettingRow title="Brightness">
            <ChoiceSelect aria-label="Brightness" className="w-24" disabled={disabled} value={value.brightness}
              options={brightness.choices.map(option)} onValueChange={brightness => edit({ brightness })} />
          </SettingRow>
          {ambient.availability === "supported" && (
            <SettingRow title="Ambient light" description="Keep a dim light on after dark.">
              <Switch aria-label="Ambient light" checked={value.ambient} disabled={disabled} onCheckedChange={ambient => edit({ ambient })} />
            </SettingRow>
          )}
          <SettingRow title="Mode" description={value.mode === "auto" ? "Turn on with motion." : "Motion won’t turn on the light."}>
            <ChoiceSelect aria-label="Mode" className="w-24" disabled={disabled} value={value.mode}
              options={mode.choices.map(option)} onValueChange={mode => edit(mode === "manual" && value.trigger === "custom" && !value.custom.length
                ? { mode, trigger: trigger.value, custom: custom.availability === "supported" ? custom.value : [] } : { mode })} />
          </SettingRow>
          {value.mode === "auto" && (
            <SettingRow title="Turn on for">
              <ChoiceSelect aria-label="Turn on for" className="w-36" disabled={disabled} value={value.trigger}
                options={trigger.choices.map(option)} onValueChange={trigger => edit({
                  trigger, custom: trigger === "custom" && custom.availability === "supported" ? custom.value : [],
                })} />
            </SettingRow>
          )}
        </Card>
      </Section>
      {value.mode === "auto" && value.trigger === "custom" && custom.availability === "supported" && (
        <Section title="Custom triggers">
          <Card className="divide-y divide-border/50">
            {custom.choices.map(type => {
              const [name, Icon] = events[type];
              return (
                <label key={type} className="flex min-h-10 items-center gap-2.5 px-3.5 py-2 text-sm hover:bg-muted/30">
                  <Icon aria-hidden className="size-4 text-muted-foreground" />
                  <span className="flex-1">{name}</span>
                  <Checkbox aria-label={name} checked={value.custom.includes(type)} disabled={disabled}
                    onCheckedChange={checked => edit({ custom: checked ? [...value.custom, type] : value.custom.filter(t => t !== type) })} />
                </label>
              );
            })}
          </Card>
        </Section>
      )}
    </>
  );
}

type Draft = { expected: LightPolicy; policy: LightPolicy };
type Snapshot = SettingsSnapshot<"lights">;

export function Lighting({ camera }: { camera: CameraView }) {
  const query = "camera.settings.get";
  const { data, error, loading, refetch } = useQuery<Snapshot>(query, { camera: camera.id, group: "lights" }, { enabled: false });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failure, setFailure] = useState("");
  const [saving, setSaving] = useState(false);
  const { dialog, confirm } = useConfirm();
  const form = useRef<HTMLDivElement>(null);
  const running = useRef(false);
  // Check freshness on entry without making live video wait for the group.
  useEffect(() => { void refetch(); }, [refetch]);
  useEffect(() => {
    if (!saving) return mountQuery(query, { camera: camera.id, group: "lights" });
  }, [camera.id, saving]);

  const retry = async () => {
    const result = await refetch({ fresh: true });
    if (!result.error && !result.data?.stale) setFailure("");
  };
  const saved = data && currentPolicy(data.fields);
  const value = draft?.policy ?? saved;
  const changed = !saving && draft && saved && !samePolicy(draft.expected, saved);
  const invalid = value?.trigger === "custom" && !value.custom.length;
  const unavailable = error || data?.stale || !saved || !camera.online || !camera.on;
  const blocked = !!(loading || unavailable || failure || changed || saving);
  const cancel = () => {
    setDraft(null);
    setFailure("");
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-label="Brightness"]')?.focus());
  };
  const save = async () => {
    if (!draft || running.current || blocked || invalid) return;
    running.current = true;
    setSaving(true);
    try {
      const params = { camera: camera.id, ...draft };
      const id = "camera.light_policy.set";
      let result = await execute<Snapshot>(id, params);
      if (!form.current) return;
      if (!result.ok && result.error.code === "needs_confirm") {
        if (!await confirm({ title: `Change lighting on ${camera.displayName}?`, message: result.error.message,
          effect: "write", offline: true, confirmLabel: "Save lighting" })) return;
        if (!form.current) return;
        result = await execute<Snapshot>(id, { ...params, confirm: true });
      }
      if (!form.current) return;
      if (!result.ok) {
        if (result.error.code === "not_signed_in" || result.error.code === "not_supported") setDraft(null);
        setFailure(result.error.message);
        if (result.error.code !== "brand_error" || result.error.detail?.setting?.state === "unverified") return;
      }
      await refetch({ fresh: true });
      if (result.ok) setDraft(null);
    } finally {
      running.current = false;
      setSaving(false);
    }
  };

  if (!data && !error) return <span role="status" className="text-xs text-muted-foreground">Checking lighting…</span>;
  return (
    <div ref={form} className="flex flex-col gap-4" data-light-policy>
      {data && saved && value && (
        <PolicyRows fields={data.fields} value={value} disabled={blocked} edit={patch => {
          const expected = draft?.expected ?? saved;
          const policy = { ...value, ...patch };
          setDraft(samePolicy(policy, expected) ? null : { expected, policy });
        }} />
      )}
      {changed && !unavailable ? (
        <p role="alert" className="text-sm text-foreground">Lighting changed. Cancel to load the saved settings.</p>
      ) : (unavailable || failure) && (
        <Card><UnavailableRow title="Light settings" loading={loading} retry={retry}
          reason={failure || (!camera.online || !camera.on ? "Unavailable while the camera is offline or off." : "Unavailable")} /></Card>
      )}
      {draft && (
        <>
          {saved && <p className="text-xs text-muted-foreground">Saved · {summary(saved)}</p>}
          {invalid && <p role="alert" className="text-xs text-warning">Select at least one trigger.</p>}
          <DraftActions dirty saving={saving} canSave={!blocked && !invalid} onCancel={cancel} onSave={save} />
        </>
      )}
      {dialog}
    </div>
  );
}
