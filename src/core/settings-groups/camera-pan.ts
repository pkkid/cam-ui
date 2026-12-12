import { z } from "zod";
import { BackendError } from "../errors";
import type { Capability } from "../model";
import { group, integerSetting, setting, switchSetting, validateSettingWrite } from "./field";

export const position = z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N} ._'-]+$/u);
const names = z.array(position).min(1).refine(items => new Set(items).size === items.length);
const home = setting(position, { choices: names }).refine(field =>
  field.availability !== "supported" || field.choices.includes(field.value));
export const revision = z.string().regex(/^[a-f0-9]{64}$/).describe("revision from camera.settings.get for group pan");

export const pan = group("pan", {
  tracking: switchSetting,
  speed: integerSetting,
  home,
  scan: switchSetting,
  waypoints: setting(names, {}),
}).extend({
  revision,
  reset: z.boolean(),
  // A scan on this profile excludes a fixed zone. Verify retention separately.
  zoneEnabled: z.boolean().optional(),
  maskRevision: revision.optional(),
}).refine(({ fields, zoneEnabled, maskRevision }) => fields.scan.availability !== "supported" ||
  (zoneEnabled !== undefined && maskRevision !== undefined));

export type PanSnapshot = z.infer<typeof pan>;
export type PanChange =
  | { key: "tracking" | "scan"; value: boolean }
  | { key: "speed"; value: number }
  | { key: "home"; value: string }
  | { key: "reset" };

export const panCapabilities = {
  tracking: "ptz_tracking", speed: "ptz_speed", home: "ptz_home_position",
  scan: "ptz_scan", reset: "ptz_reset", waypoints: "ptz_waypoints",
} as const satisfies Record<keyof PanSnapshot["fields"] | "reset", Capability>;

export function checkPan(capabilities: Capability[], current: PanSnapshot, expected: string, change: PanChange) {
  const { key } = change;
  if (key === "reset") {
    if (!capabilities.includes(panCapabilities.reset) || !current.reset) {
      throw new BackendError("not_supported", "This camera cannot reset its position.");
    }
  } else {
    validateSettingWrite(capabilities, panCapabilities[key], pan.shape.fields.shape[key], current.fields[key], change.value);
    if (key === "scan" && !capabilities.includes("detection_zone")) {
      throw new BackendError("not_supported", "This account cannot change the detection zone.");
    }
  }
  if (current.stale || current.revision !== expected) {
    throw new BackendError("brand_error", "Pan settings, the view or the zone changed. Reload before trying again.");
  }
}
