import { z } from "zod";
import { BackendError } from "../errors";
import type { Capability } from "../model";
import { choiceSetting, group, setting, switchSetting, validateSettingWrite } from "./field";

const modes = ["continuous", "events_only"] as const;
const mode = choiceSetting(modes);
const revision = z.int().positive();

export const storage = group("storage", {
  status: setting(z.enum(["ready", "full", "absent", "unreadable"]), {}),
  totalMb: setting(z.int().positive(), {}),
  freeMb: setting(z.int().nonnegative(), {}),
  cardRevision: setting(revision, {}),
  enabled: switchSetting,
  mode,
}).refine(({ fields: { status, totalMb, freeMb, cardRevision } }) => {
  if (!("value" in status) || status.value === "absent" || status.value === "unreadable") {
    return !("value" in totalMb || "value" in freeMb || "value" in cardRevision);
  }
  return !("value" in freeMb) || (("value" in totalMb && freeMb.value <= totalMb.value)
    && (status.value === "full") === (freeMb.value === 0));
});

export type Storage = z.infer<typeof storage>;
export const recording = z.strictObject({ enabled: z.boolean(), mode: z.enum(modes) });
export const baseline = recording.extend({ cardRevision: revision });
export type Recording = z.infer<typeof recording>;
export type Baseline = z.infer<typeof baseline>;

/** Check again at dispatch. Free space can change routinely, the card and settings must match. */
export function checkRecording(camera: string, capabilities: readonly Capability[], snapshot: Storage, expected: Baseline, next: Recording) {
  const { status, enabled, mode: current, cardRevision } = snapshot.fields;
  if (!capabilities.includes("sd_card") || !capabilities.includes("sd_recording")) {
    throw new BackendError("not_supported", "This camera cannot change local recording.");
  }
  if (snapshot.camera !== camera || snapshot.stale || !("value" in status) || status.value !== "ready" ||
      !("value" in cardRevision) || cardRevision.value !== expected.cardRevision) {
    throw new BackendError("brand_error", "The microSD card changed or is unavailable. Reload before saving.");
  }
  validateSettingWrite(capabilities, "sd_recording", switchSetting, enabled, next.enabled);
  validateSettingWrite(capabilities, "sd_recording", mode, current, next.mode);
  if (!("value" in enabled) || !("value" in current) || enabled.value !== expected.enabled || current.value !== expected.mode) {
    throw new BackendError("brand_error", "Local recording changed. Reload before saving.");
  }
}
