import type { z } from "zod";
import { choiceSetting, group, integerSetting, switchSetting, validateSettingWrite } from "./field";
import type { Capability } from "../model";

export const warningSounds = ["voice", "tone"] as const;
export const detection = group("detection", {
  motionDetection: switchSetting,
  motionSensitivity: integerSetting,
  soundSensitivity: integerSetting,
  motionTagging: switchSetting,
  motionWarning: switchSetting,
  warningSound: choiceSetting(warningSounds),
});

export const detectionNeeds = {
  motionSensitivity: "motion_sensitivity",
  soundSensitivity: "sound_sensitivity",
  motionTagging: "motion_tagging",
  motionWarning: "motion_warning",
  warningSound: "warning_sound",
} as const satisfies Record<string, Capability>;

export type DetectionKey = keyof typeof detectionNeeds;
export type DetectionFields = Omit<z.infer<typeof detection>["fields"], "motionDetection">;
export type DetectionValue = Extract<DetectionFields[DetectionKey], { availability: "supported" }>["value"];

export function validateDetection(capabilities: Capability[], fields: DetectionFields, key: DetectionKey, value: DetectionValue) {
  validateSettingWrite(capabilities, detectionNeeds[key], detection.shape.fields.shape[key], fields[key], value);
}
