import { z } from "zod";
import { BackendError } from "../errors";
import { SETTING_EVENT_TYPES, type Capability } from "../model";
import { choiceSetting, group, setting, switchSetting, validateSettingWrite } from "./field";

const mode = ["auto", "manual"] as const;
const brightness = ["low", "high"] as const;
const trigger = ["all_motion", "smart", "custom"] as const;
export const lightEvents = SETTING_EVENT_TYPES.filter(t => t !== "sound");
const selections = z.array(z.enum(lightEvents)).max(lightEvents.length).refine(types => new Set(types).size === types.length);
const custom = setting(selections, { choices: selections })
  .refine(f => f.availability !== "supported" || (f.choices.length > 0 && f.value.every(t => f.choices.includes(t))));

export const lights = group("lights", {
  spotlight: switchSetting,
  floodlight: switchSetting,
  brightness: choiceSetting(brightness),
  mode: choiceSetting(mode),
  trigger: choiceSetting(trigger),
  custom,
  ambient: switchSetting,
});

export const lightPolicy = z.strictObject({
  brightness: z.enum(brightness),
  mode: z.enum(mode),
  trigger: z.enum(trigger),
  custom: selections,
  ambient: z.boolean().optional(),
}).refine(p => (p.trigger === "custom") === (p.custom.length > 0), "Select events only for a custom trigger.");

export type LightPolicy = z.infer<typeof lightPolicy>;
export type PolicyFields = Omit<z.infer<typeof lights>["fields"], "spotlight" | "floodlight">;

export function currentPolicy(fields: PolicyFields): LightPolicy | null {
  const { brightness, mode, trigger, custom, ambient } = fields;
  if (brightness.availability !== "supported" || mode.availability !== "supported" || trigger.availability !== "supported") return null;
  if (trigger.value === "custom" && custom.availability !== "supported") return null;
  if (ambient.availability === "unavailable") return null;
  return {
    brightness: brightness.value, mode: mode.value, trigger: trigger.value,
    custom: custom.availability === "supported" ? custom.value : [],
    ...(ambient.availability === "supported" && { ambient: ambient.value }),
  };
}

export function samePolicy(a: LightPolicy, b: LightPolicy) {
  return a.brightness === b.brightness && a.mode === b.mode && a.trigger === b.trigger && a.ambient === b.ambient &&
    a.custom.length === b.custom.length && a.custom.every(t => b.custom.includes(t));
}

/** The command and the last step of demo dispatch both check the entire draft. */
export function checkPolicy(caps: Capability[], fields: PolicyFields, next: LightPolicy, expected: LightPolicy) {
  const schemas = lights.shape.fields.shape;
  if (next.trigger !== "all_motion" && !caps.includes("light_smart")) {
    throw new BackendError("not_supported", "This camera does not offer smart light triggers.");
  }
  validateSettingWrite(caps, "light_policy", schemas.brightness, fields.brightness, next.brightness);
  validateSettingWrite(caps, "light_policy", schemas.mode, fields.mode, next.mode);
  validateSettingWrite(caps, "light_policy", schemas.trigger, fields.trigger, next.trigger);
  if (next.trigger === "custom") validateSettingWrite(caps, "light_smart", custom, fields.custom, next.custom);
  if (next.ambient !== undefined) validateSettingWrite(caps, "ambient_light", switchSetting, fields.ambient, next.ambient);
  if (fields.ambient.availability === "supported" && next.ambient === undefined) throw new BackendError("bad_params", "Include the ambient light setting.");
  const current = currentPolicy(fields);
  if (!current || !samePolicy(current, expected)) throw new BackendError("brand_error", "Lighting changed. Reload before saving.");
}
