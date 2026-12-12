import type { ContextType } from "react";
import type { QuickControls } from "../QuickControls";
import type { CameraSwitch } from "../useCameraWrite";
import type { CameraView, SettingEventType, SettingsSnapshot } from "../../../../../../core/model";
import type { RuleValues } from "../../../../../../core/settings-groups/camera-rules";

export const typeNames: Record<SettingEventType, string> = {
  person: "Person", friendly_face: "Friendly faces", pet: "Pet", vehicle: "Vehicle",
  package: "Package", other_motion: "Other motion", sound: "Sound",
};

export const modeNames = { all: "All events", smart: "Smart events" };
export type Rules = SettingsSnapshot<"rules">;

export type RuleMasters = Pick<CameraView["settings"], "notifications" | "motionDetection">;

/** The camera list can lag a verified quick edit. Never substitute the pending request. */
export function ruleMasters(quick: ContextType<typeof QuickControls>): RuleMasters {
  function confirmed(state?: CameraSwitch) {
    if (!state || state.hidden || state.readError || state.paused || state.edit?.error || !state.field || !("value" in state.field)) return null;
    return state.edit?.confirmed ?? state.field.value;
  }
  return { notifications: confirmed(quick?.notifications), motionDetection: confirmed(quick?.motionDetection) };
}

/** Alerts uses the same saved choices. Recording never determines push eligibility. */
export function activeNotifications(camera: CameraView, snapshot?: Rules, masters: RuleMasters = camera.settings): SettingEventType[] | null {
  const { notifications, motionDetection } = masters;
  if (notifications === false) return [];
  if (notifications === null || !snapshot || snapshot.camera !== camera.id || snapshot.stale) return null;
  const { notify } = snapshot.fields;
  if (!("value" in notify)) return null;
  if (motionDetection === null && notify.value.some(type => type !== "sound")) return null;
  return notify.value.filter(type => type === "sound" || motionDetection);
}

export function toggle(types: SettingEventType[], type: SettingEventType) {
  return types.includes(type) ? types.filter(t => t !== type) : [...types, type];
}

export function describeRules(rules: RuleValues, key: keyof RuleValues) {
  switch (key) {
    case "motion": return rules.motion ? "Motion on" : "Motion off";
    case "sound": return rules.sound ? "Sound on" : "Sound off";
    case "mode": return modeNames[rules.mode];
    case "record":
    case "notify": return `${key === "record" ? "Smart recordings" : "Alerts"} for ${rules[key].map(t => typeNames[t]).join(", ") || "no event types"}`;
  }
}
