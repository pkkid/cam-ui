import { z } from "zod";
import { BackendError } from "../errors";
import type { Capability } from "../model";
import { choiceSetting, group, switchSetting, validateSettingWrite } from "./field";

export const chimeType = z.enum(["mechanical", "digital", "off"]);
export type ChimeType = z.infer<typeof chimeType>;
const chime = choiceSetting(chimeType.options);

export const doorbell = group("doorbell", { chime, ringNotifications: switchSetting });
export type Doorbell = z.infer<typeof doorbell>;
export type DoorbellEdit =
  | { key: "chime"; expected: ChimeType; value: ChimeType }
  | { key: "ringNotifications"; expected: boolean; value: boolean };

export function doorbellValue(value: DoorbellEdit["value"]) {
  return typeof value === "boolean" ? value ? "on" : "off" : value;
}

export function checkDoorbellEdit(caps: readonly Capability[], fields: Doorbell["fields"], edit: DoorbellEdit) {
  const field = fields[edit.key];
  if (edit.key === "chime") {
    validateSettingWrite(caps, "chime", chime, fields.chime, edit.value);
  } else {
    validateSettingWrite(caps, "ring_notifications", switchSetting, fields.ringNotifications, edit.value);
  }
  if ("value" in field && field.value !== edit.expected) {
    const actual = field.value;
    throw new BackendError("brand_error", `This setting changed to ${doorbellValue(actual)}. Reload before saving.`,
      typeof actual === "boolean" ? { setting: { state: "conflict", actual } } : undefined);
  }
}
