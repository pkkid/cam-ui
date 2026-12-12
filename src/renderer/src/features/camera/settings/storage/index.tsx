import { ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { bridge, execute, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { Switch } from "~/components/ui/switch";
import { ChoiceSelect } from "~/features/settings/parts";
import type { Baseline, Recording, Storage } from "../../../../../../core/settings-groups/camera-storage";
import { useConfirm } from "../../ControlsSection";
import { FormatCard } from "../format";
import { useCameraDraft } from "../drafts";
import { SettingRow, UnavailableRow } from "../Rows";
import type { SettingsPageProps } from "../search";

const labels = { continuous: "Continuous", events_only: "Events only" };
const capacity = (mb: number) => mb < 1000 ? `${mb} MB` : `${Number((mb / 1000).toFixed(1))} GB`;
const describe = (draft: Recording) => draft.enabled ? labels[draft.mode] : "Recording off";

function CardSpace({ status, totalMb, freeMb }: Storage["fields"]) {
  if (!("value" in status)) return null;
  if (status.value === "absent" || status.value === "unreadable") {
    return <div role="status" className="px-3.5 py-3">
      <p className="text-sm font-medium">{status.value === "absent" ? "No microSD card" : "Unreadable card"}</p>
      <p className="text-xs text-muted-foreground">{status.value === "absent"
        ? "Insert a card in the camera, then refresh." : "Check the card in the camera, then refresh."}</p>
    </div>;
  }
  const full = status.value === "full";
  const total = "value" in totalMb ? totalMb.value : null;
  const free = "value" in freeMb ? freeMb.value : null;
  return (
    <div className="flex flex-col gap-2 px-3.5 py-3 tabular-nums">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">{total ? `${capacity(total)} card` : "Capacity unknown"}</span>
        <span className="text-xs text-muted-foreground">{free !== null ? `${capacity(free)} free` : "Free space unknown"}</span>
      </div>
      {total && free !== null && (
        <div role="meter" aria-label="Card space used" aria-valuemin={0} aria-valuemax={total} aria-valuenow={total - free}
          aria-valuetext={`${capacity(total - free)} of ${capacity(total)} used`} className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className={full ? "h-full bg-warning" : "h-full rounded-full bg-foreground/70"} style={{ width: `${100 * (1 - free / total)}%` }} />
        </div>
      )}
      <p role="status" className="text-xs text-muted-foreground">
        {total && free !== null && `${capacity(total - free)} used · `}
        {full ? "Card full. Check the card before relying on new recordings." : "Ready"}
      </p>
    </div>
  );
}

type Edit = { expected: Baseline; next: Recording };

export function StorageFields({ fields, disabled, change, retry }: {
  fields: Storage["fields"]; disabled: boolean; change: (edit: Edit) => void; retry: () => void;
}) {
  const { enabled, mode, cardRevision, status } = fields;
  if (!("value" in status)) return <UnavailableRow title="Card status" loading={disabled} retry={retry}
    reason={status.availability === "unavailable" && status.reason === "offline" ? "Unavailable while the camera is offline or off." : "Unavailable"} />;
  const visible = status.value === "ready" || status.value === "full";
  const rows = () => {
    if (!("value" in enabled) || !("value" in mode)) {
      return enabled.availability === "unavailable" || mode.availability === "unavailable"
        ? <UnavailableRow title="Local recording" loading={disabled} retry={retry} /> : null;
    }
    if (enabled.availability !== "supported" || mode.availability !== "supported" || !("value" in cardRevision) || status.value === "full") {
      const reason = status.value === "full" ? "Read only while the card is full." : "You can only view this setting.";
      return <SettingRow title="Local recording" description={reason}>
        <span className="text-sm">{enabled.value ? labels[mode.value] : "Off"}</span>
      </SettingRow>;
    }
    const expected = { cardRevision: cardRevision.value, enabled: enabled.value, mode: mode.value };
    return (
      <>
        <SettingRow title="Record to microSD card">
          <Switch aria-label="Record to microSD card" checked={enabled.value} disabled={disabled}
            onCheckedChange={value => change({ expected, next: { enabled: value, mode: mode.value } })} />
        </SettingRow>
        <SettingRow title="Recording mode" dim={!enabled.value}>
          <ChoiceSelect aria-label="Recording mode" className="w-32" value={mode.value}
            options={mode.choices.map(value => ({ value, label: labels[value] }))}
            disabled={disabled || !enabled.value || mode.choices.length < 2}
            onValueChange={value => value !== mode.value && change({ expected, next: { enabled: enabled.value, mode: value } })} />
        </SettingRow>
      </>
    );
  };
  return <><CardSpace {...fields} />{visible && rows()}</>;
}

export function StoragePage({ camera, link }: SettingsPageProps) {
  const { data, error, loading, refetch } = useQuery<Storage>("camera.sd.get", { camera: camera.id });
  const { confirm, dialog } = useConfirm();
  const [formatting, setFormatting] = useState(false);
  const [saving, setSaving] = useState<Recording | null>(null);
  const [failure, setFailure] = useState<{ draft: Recording; message: string } | null>(null);
  const generation = useRef(0);
  const pending = useRef(false);
  useCameraDraft(!!failure);
  // Re-entering a non-polled page must also notice a card swap.
  useEffect(() => { void refetch(); }, [refetch, camera.online, camera.on]);
  useLayoutEffect(() => {
    const stop = bridge().on?.(event => {
      if (event.type === "session.changed" || event.type === "demo.changed") {
        generation.current++;
        pending.current = false;
        setSaving(null);
        setFailure(null);
      }
    });
    return () => { generation.current++; stop?.(); };
  }, []);
  const refresh = async () => {
    const current = generation.current;
    const result = await refetch({ fresh: true });
    if (current === generation.current && !result.error) setFailure(null);
  };
  const change = async ({ expected, next }: Edit) => {
    if (pending.current || failure || loading || formatting) return;
    pending.current = true;
    const current = generation.current;
    const params = { camera: camera.id, ...next, expected };
    const write = (confirmed = false) => execute<Storage>("camera.sd_recording.set", { ...params, confirm: confirmed });
    try {
      setSaving(next);
      let result = await write();
      if (current !== generation.current) return;
      if (!result.ok && result.error.code === "needs_confirm") {
        setSaving(null);
        const ok = await confirm({
          effect: "write", offline: true, message: result.error.message,
          title: next.enabled ? `Record only events on ${camera.displayName}?` : `Stop local recording on ${camera.displayName}?`,
          confirmLabel: next.enabled ? "Record events only" : "Stop recording",
        });
        if (!ok || current !== generation.current) return;
        setSaving(next);
        result = await write(true);
      }
      if (current !== generation.current) return;
      if (result.ok) await refresh();
      else if (result.error.code !== "not_signed_in") setFailure({ draft: next, message: result.error.message });
    } finally {
      if (current === generation.current) {
        pending.current = false;
        setSaving(null);
      }
    }
  };
  // M8.15 owns the shared recorded-audio field and capability.
  const image = camera.capabilities.some((cap: string) => cap === "record_sound") ? link("image") : undefined;
  return (
    <Section title="microSD card" data-storage="" tools={
      <Button variant="ghost-muted" aria-label="Refresh card status" onClick={refresh} disabled={loading || !!saving || !!failure || formatting}>
        <RefreshCw /> Refresh
      </Button>
    }>
      <Card className="divide-y divide-border/50">
        {error || data?.stale ? <UnavailableRow title="Card status" retry={refresh} loading={loading} />
          : data ? <StorageFields fields={data.fields} disabled={!!saving || !!failure || loading || formatting} change={change} retry={refresh} />
          : <p role="status" className="px-3.5 py-3 text-sm text-muted-foreground">Checking card…</p>}
        {image && <SettingRow title="Record sound" description="Shared with event clips">
          <Button variant="ghost-muted" size="tool" onClick={image}>Image <ChevronRight /></Button>
        </SettingRow>}
      </Card>
      {saving && <p role="status" className="text-xs text-muted-foreground">Saving… {describe(saving)}</p>}
      {failure && <div role="alert" className="flex flex-col items-start gap-2 text-xs">
        <p>{failure.message}</p>
        <span className="text-muted-foreground">Requested change · {describe(failure.draft)}</span>
        <Button variant="outline" size="tool" onClick={refresh} disabled={loading}>Discard change and reload</Button>
      </div>}
      <p className="text-xs text-muted-foreground">These settings don’t change cloud recording or alerts.</p>
      {dialog}
      <FormatCard camera={camera} card={error ? undefined : data} disabled={loading || !!saving || !!failure}
        setBusy={setFormatting} refresh={() => refetch({ fresh: true })} />
    </Section>
  );
}
