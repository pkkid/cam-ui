import { createContext, use } from "react";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import type { CameraView } from "../../../../../core/model";
import type { SwitchRow } from "../ControlsSection";
import { FieldRow, SettingRow, UnavailableRow } from "./Rows";
import { useCameraWrite, type CameraSwitch, type Edit, type WriteDeps, type WriteRequest } from "./useCameraWrite";

type Name = "motionDetection" | "notifications";
type Alarm = "smokeAlarm" | "coAlarm";
export type QuickControlState = Record<Name, CameraSwitch> & Partial<Record<Alarm, CameraSwitch>>;
export const QuickControls = createContext<QuickControlState | null>(null);

export function useQuickControls(camera: CameraView, confirm: WriteDeps["confirm"]) {
  const motion = camera.capabilities.includes("motion_detection");
  const alerts = camera.capabilities.includes("notifications");
  const motionDetection = useCameraWrite(camera.id, "detection", motion || camera.settings.motionDetection !== null, confirm);
  const smoke = camera.capabilities.includes("smoke_alarm");
  const co = camera.capabilities.includes("co_alarm");
  const readSmoke = smoke || camera.settings.smokeAlarm != null;
  const readCo = co || camera.settings.coAlarm != null;
  const notifications = useCameraWrite(camera.id, "alerts", alerts || camera.settings.notifications !== null || readSmoke || readCo, confirm);
  const smokeAlarm = useCameraWrite(camera.id, "alerts", readSmoke, confirm, "smokeAlarm");
  const coAlarm = useCameraWrite(camera.id, "alerts", readCo, confirm, "coAlarm");
  // A reported value alone never grants control of a shared camera.
  const visible = (state: CameraSwitch, writable: boolean) =>
    writable || state.field?.availability === "read_only" ? state : { ...state, hidden: true };
  return {
    motionDetection: visible(motionDetection, motion), notifications: visible(notifications, alerts),
    smokeAlarm: visible(smokeAlarm, smoke), coAlarm: visible(coAlarm, co),
  };
}

const value = (on: boolean) => on ? "On" : "Off";

export function outcome(edit: Edit) {
  const detail = edit.error?.detail?.setting;
  const reason = detail?.state === "conflict" ? "Changed elsewhere. Nothing sent."
    : detail?.state === "mismatch" ? "The camera did not apply the change."
    : detail?.state === "unverified" ? (detail.reason === "partial"
      ? "Could not verify. Only part of the change may have applied." : "Could not verify the change.")
    : edit.error?.message;
  const label = detail && "actual" in detail ? "Current value" : "Last confirmed";
  return `${reason} ${label} ${value(edit.confirmed)}. Requested ${value(edit.draft)}.`;
}

/** The overview and detail page render the same confirmed switch. */
export function QuickSwitch({ name, row, request, reason }: {
  name: Name | Alarm;
  row: Pick<SwitchRow, "title" | "description">;
  request: (next: boolean) => WriteRequest;
  reason: string | null;
}) {
  const state = use(QuickControls)?.[name];
  if (!state || state.hidden) return null;
  const { field, edit, refresh, loading, saving, paused, readError } = state;
  const labelId = `control-${name}`;
  const title = row.title;
  if (edit?.error) {
    return (
      <SettingRow title={title} labelId={labelId} description={<span role="alert">
        {outcome(edit)} {readError?.message}
      </span>}>
        <Button size="tool" variant="outline" aria-label={`Refresh ${title}`} disabled={loading || paused} onClick={refresh}>
          {loading ? "Checking…" : "Refresh"}
        </Button>
      </SettingRow>
    );
  }
  if (paused || reason) {
    return <SettingRow title={title} dim={!!reason} description={<span role="status">{reason ?? readError?.message}</span>}>
      <Switch checked={null} disabled aria-label={title} onCheckedChange={() => {}} />
    </SettingRow>;
  }
  if (!field || field.availability === "unavailable") {
    return <UnavailableRow title={title} loading={loading} retry={refresh}
      reason={readError?.message ?? (field?.reason === "offline" ? "Unavailable while the camera is offline." : "Unavailable")} />;
  }
  if (field.availability !== "supported") {
    return <FieldRow title={title} field={field} retry={refresh}>{() => null}</FieldRow>;
  }
  const checked = edit?.confirmed ?? field.value;
  const description = saving && edit ? <span role="status">Saving… Requested {value(edit.draft)}.</span>
    : !checked && name === "notifications" ? "Push alerts are off. Recording settings are unchanged."
    : !checked && (name === "smokeAlarm" || name === "coAlarm") ? "The camera won’t listen for this alarm."
    : row.description;
  return (
    <SettingRow title={title} labelId={labelId} description={description}>
      <Switch aria-labelledby={labelId} checked={checked}
        disabled={loading || saving}
        onCheckedChange={next => state.change(request(next), next)} />
    </SettingRow>
  );
}
