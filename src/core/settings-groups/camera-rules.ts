import { z } from "zod";
import { BackendError } from "../errors";
import { SETTING_EVENT_TYPES } from "../model";
import { choiceSetting, group, setting, switchSetting } from "./field";

const modes = ["all", "smart"] as const;
const types = z.array(z.enum(SETTING_EVENT_TYPES)).max(SETTING_EVENT_TYPES.length)
  .refine(list => new Set(list).size === list.length, "Choose each event type once.");
const selections = setting(types, { choices: types }).refine(field =>
  field.availability !== "supported" || field.value.every(type => field.choices.includes(type)));

export const rules = group("rules", {
  motion: switchSetting,
  sound: switchSetting,
  mode: choiceSetting(modes),
  record: selections,
  notify: selections,
});

export const ruleValues = z.strictObject({
  motion: z.boolean(),
  sound: z.boolean(),
  mode: z.enum(modes),
  record: types.describe("Saved Smart motion types. The Sound row follows sound."),
  notify: types.describe("Notification types, independent of recording."),
});
export type RuleValues = z.infer<typeof ruleValues>;
type Fields = z.infer<typeof rules>["fields"];

export function valuesOf({ motion, sound, mode, record, notify }: Fields): RuleValues | null {
  if (!("value" in motion && "value" in sound && "value" in mode && "value" in record && "value" in notify)) return null;
  return { motion: motion.value, sound: sound.value, mode: mode.value, record: record.value, notify: notify.value };
}

export function differences(a: RuleValues, b: RuleValues) {
  return (["motion", "sound", "mode", "record", "notify"] as const).filter(key => {
    if (key !== "record" && key !== "notify") return a[key] !== b[key];
    return SETTING_EVENT_TYPES.some(type => a[key].includes(type) !== b[key].includes(type));
  });
}

/** Compare only exposed settings. Adapters retain the rest of their payload privately. */
export function checkDraft(fields: Fields, expected: RuleValues, value: RuleValues) {
  if (Object.values(fields).some(field => field.availability === "unavailable")) {
    throw new BackendError("brand_error", "Event rules are unavailable. Refresh and try again.");
  }
  const { record, notify, mode } = fields;
  if (record.availability !== "supported" || notify.availability !== "supported" || mode.availability !== "supported" ||
      fields.motion.availability !== "supported" || fields.sound.availability !== "supported" ||
      !mode.choices.includes(value.mode) || value.record.some(t => !record.choices.includes(t)) ||
      value.notify.some(t => !notify.choices.includes(t))) {
    throw new BackendError("not_supported", "These event rules cannot be changed on this camera.");
  }
  if (differences(valuesOf(fields)!, expected).length) {
    throw new BackendError("brand_error", "Event rules changed. Reload before saving.");
  }
}
