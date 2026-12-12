import type { z } from "zod";
import { BackendError } from "../errors";
import type { Capability } from "../model";
import { choiceSetting, group, switchSetting, validateSettingWrite } from "./field";

export const nightModes = ["auto", "on", "off"] as const;
export const switchModes = ["dusk", "dark"] as const;
export const infraredModes = ["far", "near", "off"] as const;

export const image = group("image", {
  nightVision: choiceSetting(nightModes),
  nightSwitch: choiceSetting(switchModes),
  infrared: choiceSetting(infraredModes),
  statusLight: switchSetting,
  flipped: switchSetting,
  timestamp: switchSetting,
  logo: switchSetting,
  recordSound: switchSetting,
});

export type ImageFields = z.infer<typeof image>["fields"];
export type ImageKey = keyof ImageFields;
export const imageCapabilities = {
  nightVision: "night_vision", nightSwitch: "night_switch", infrared: "infrared",
  statusLight: "status_light", flipped: "flip", timestamp: "timestamp", logo: "logo", recordSound: "record_sound",
} as const satisfies Record<ImageKey, Capability>;

/** The other four settings already have property or session routes. */
type ExtraKey = "nightSwitch" | "infrared" | "timestamp" | "recordSound";
export type ImageUpdate = {
  [K in ExtraKey]: {
    key: K; value: Extract<ImageFields[K], { availability: "supported" }>["value"];
  }
}[ExtraKey];

export function checkImageEdit(caps: readonly Capability[], fields: ImageFields, key: ImageKey, value: unknown) {
  validateSettingWrite(caps, imageCapabilities[key], image.shape.fields.shape[key], fields[key], value);
  const mode = "value" in fields.nightVision ? fields.nightVision.value : null;
  if (key === "nightSwitch" && mode !== "auto") {
    throw new BackendError("bad_params", "Switch conditions need automatic night vision.");
  }
  if (key === "infrared" && mode !== "auto" && mode !== "on") {
    throw new BackendError("bad_params", "Infrared lights need night vision set to Auto or On.");
  }
}
