import { Moon } from "lucide-react";
import { useEffect, useState } from "react";

import { execute, invalidate, useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Section } from "~/components/ui/card";
import { trackWrite } from "~/components/ui/status";
import { Switch } from "~/components/ui/switch";
import { ChoiceSelect } from "~/features/settings/parts";
import type { CameraView, SettingsSnapshot } from "../../../../../../core/model";
import type { imageCapabilities, ImageFields, ImageKey } from "../../../../../../core/settings-groups/camera-image";
import { useConfirm } from "../../ControlsSection";
import { useCameraDraft } from "../drafts";
import { FieldRow, UnavailableRow } from "../Rows";
import type { Category, SettingsPageProps } from "../search";

const rows: { [K in ImageKey]: { title: string; cap: typeof imageCapabilities[K]; aliases?: string; hint?: string } } = {
  nightVision: { title: "Night vision", cap: "night_vision", aliases: "auto" },
  nightSwitch: { title: "Switch at", cap: "night_switch", aliases: "conditions dusk dark", hint: "Dusk switches earlier than Dark." },
  infrared: { title: "Infrared lights", cap: "infrared", aliases: "IR illumination" },
  flipped: { title: "Rotate 180°", cap: "flip", aliases: "flip upside down", hint: "For an upside-down camera." },
  timestamp: { title: "Show timestamp", cap: "timestamp", aliases: "overlay time date" },
  logo: { title: "Show logo", cap: "logo", aliases: "overlay watermark" },
  recordSound: { title: "Record sound", cap: "record_sound", aliases: "recording audio", hint: "Include audio in recordings. Live listening stays the same." },
  statusLight: { title: "Camera status light", cap: "status_light", aliases: "LED" },
};

export function imageCategory(camera: CameraView): Category | undefined {
  const summary: Partial<Record<ImageKey, Value | null>> = camera.settings;
  const available = (Object.keys(rows) as ImageKey[]).filter(key =>
    camera.capabilities.includes(rows[key].cap) || summary[key] != null);
  if (!available.length) return;
  const audio = available.includes("recordSound");
  const description = [
    available.includes("nightVision") && "Night vision",
    (available.includes("timestamp") || available.includes("logo")) && "overlays",
    audio && "record sound",
  ].filter(Boolean).join(", ");
  return {
    id: "image", title: audio ? "Image & audio" : "Image", icon: Moon, Page: ImagePage,
    description: description ? label(description) : available.map(key => rows[key].title).join(", "),
    keywords: available.map(key => `${rows[key].title} ${rows[key].aliases ?? ""}`).join(" "),
  };
}

const sections: [string, ImageKey[]][] = [
  ["Night vision", ["nightVision", "nightSwitch", "infrared"]],
  ["Picture", ["flipped", "timestamp", "logo"]],
  ["Audio", ["recordSound"]],
  ["Camera", ["statusLight"]],
];

type Value = string | boolean;
type Edit = { key: ImageKey; value: Value; expected: Value };
const label = (value: Value) => typeof value === "boolean" ? value ? "On" : "Off" : value[0]!.toUpperCase() + value.slice(1);

export function ImageControls({ camera, fields, busy, change, retry }: {
  camera: CameraView;
  fields: ImageFields;
  busy: boolean;
  change: (edit: Edit) => void;
  retry: () => void;
}) {
  const night = "value" in fields.nightVision ? fields.nightVision.value : null;
  function row(key: ImageKey) {
    const { title, hint } = rows[key];
    const reason = key === "nightSwitch" && night !== "auto" ? "Set night vision to Auto to choose when it starts."
      : key === "infrared" && (!night || night === "off") ? "Set night vision to Auto or On to use infrared lights." : null;
    const aria = `${title} for ${camera.displayName}`;
    return (
      <FieldRow key={key} title={title} field={fields[key]} retry={retry} description={reason ?? hint}>
        {field => {
          const disabled = busy || !!reason || !camera.on || !camera.online || !camera.capabilities.includes(rows[key].cap);
          const update = (value: Value) => {
            if (!disabled && field.value !== value) change({ key, value, expected: field.value });
          };
          return "choices" in field
            ? <ChoiceSelect aria-label={aria} className="w-24" value={field.value} disabled={disabled}
                options={field.choices.map(value => ({ value, label: label(value) }))} onValueChange={update} />
            : <Switch aria-label={aria} checked={field.value} disabled={disabled} onCheckedChange={update} />;
        }}
      </FieldRow>
    );
  }
  return sections.map(([title, keys]) => {
    const visible = keys.filter(key => ["supported", "read_only", "unavailable"].includes(fields[key].availability));
    return visible.length ? (
      <Section key={title} title={title}>
        <Card className="divide-y divide-border/50">{visible.map(row)}</Card>
      </Section>
    ) : null;
  });
}

function ImagePage({ camera, stream }: SettingsPageProps) {
  const { data, loading, error, refetch } = useQuery<SettingsSnapshot<"image">>("camera.settings.get", { camera: camera.id, group: "image" });
  // Re-entering a non-polled group must let its reader check freshness.
  // useQuery shares the first in-flight read, including on initial mount.
  useEffect(() => { void refetch(); }, [refetch]);
  const { dialog, confirm } = useConfirm();
  const [pending, setPending] = useState<Edit | null>(null);
  const [failure, setFailure] = useState<{ message: string; draft?: Edit } | null>(null);
  useCameraDraft(!!failure?.draft);
  const retry = async () => {
    const result = await refetch({ fresh: true });
    if (!result.error && result.data && !result.data.stale) {
      const draft = failure?.draft;
      if (draft && !("value" in result.data.fields[draft.key])) return;
      setFailure(null);
      invalidate(["camera.get", "camera.list"]);
    }
  };

  async function change(edit: Edit) {
    const { key, value, expected } = edit;
    const trigger = document.activeElement;
    const id = `camera.${rows[key].cap}.set`;
    const param = key === "flipped" ? "flipped" : typeof value === "string" ? "mode" : "enabled";
    const params = { camera: camera.id, expected, [param]: value };
    setPending(edit);
    setFailure(null);
    let result = await trackWrite(execute(id, params));
    if (!result.ok && result.error.code === "needs_confirm") {
      if (!await confirm({
        effect: "write", offline: true, title: `Stop recording sound on ${camera.displayName}?`,
        message: result.error.message, confirmLabel: "Stop recording sound",
      })) {
        setPending(null);
        if (trigger instanceof HTMLElement) requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
        return;
      }
      result = await trackWrite(execute(id, { ...params, confirm: true }));
    }
    setPending(null);
    if (!result.ok) {
      const uncertain = result.error.detail?.setting?.state === "unverified" || result.error.code === "network_error";
      const keepDraft = uncertain || result.error.code === "brand_error";
      setFailure({ message: result.error.message, draft: keepDraft ? edit : undefined });
      if (uncertain) return;
    }
    // The next snapshot shows the observed value, even on mismatch. Never restart playback.
    invalidate(["camera.get", "camera.list", "camera.settings.get"]);
  }

  if (error || data?.stale || !data) {
    return <Card><UnavailableRow title="Image settings" reason={error?.message} loading={loading || (!error && !data)} retry={retry} /></Card>;
  }
  const draft = failure?.draft ?? pending;
  const fields = { ...data.fields };
  if (fields.logo.availability === "supported" && stream?.state !== "live") {
    fields.logo = { availability: "unavailable", reason: "session_required" };
  }
  return (
    <div data-slot="image-settings" className="flex flex-col gap-6">
      {(failure || pending) && (
        <div role="status" className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="flex-1">
            {failure?.message ?? "Saving…"} {draft && `${rows[draft.key].title} · ${label(draft.value)}`}
          </span>
          {failure && <Button size="tool" variant="outline" disabled={loading} onClick={retry}>Refresh</Button>}
        </div>
      )}
      <ImageControls camera={camera} fields={fields} busy={!!pending || !!failure?.draft || loading} change={change} retry={retry} />
      {dialog}
    </div>
  );
}
