import { z } from "zod";
import { group, setting, switchSetting } from "./field";

// Logical cells in displayed order, left to right from the top row.
// Only the backend knows how its sensor packs and orients them.
const mask = z.string().min(1).max(4096).regex(/^[01]+$/);
const view = z.string().regex(/^[a-f0-9]{64}$/);
const dimension = z.int().min(1).max(64);
export const zone = group("zone", {
  enabled: switchSetting,
  mask: setting(mask, {}),
}).extend({
  columns: dimension, rows: dimension,
  scanning: z.boolean().optional(),
  rotation: z.union([z.literal(0), z.literal(180)]),
  view,
}).refine(({ fields, columns, rows }) => !("value" in fields.mask) ||
  (fields.mask.value.length === columns * rows &&
    (!("value" in fields.enabled && fields.enabled.value) || fields.mask.value.includes("1"))));

export const zoneChange = z.strictObject({
  enabled: z.boolean(), mask,
  expected: z.strictObject({ view, enabled: z.boolean(), mask }),
}).refine(change => change.enabled ? change.mask.includes("1") : change.mask === change.expected.mask,
  "Select at least one square when enabled. Keep the saved squares when disabling.");

export type ZoneChange = z.infer<typeof zoneChange>;
export type ZoneValue = ZoneChange["expected"];

export function zoneValue(snapshot: z.infer<typeof zone>): ZoneValue | null {
  const { enabled, mask } = snapshot.fields;
  if (snapshot.scanning || enabled.availability !== "supported" || mask.availability !== "supported" || snapshot.stale) return null;
  return { view: snapshot.view, enabled: enabled.value, mask: mask.value };
}

export function sameZone(a: ZoneValue, b: ZoneValue) {
  return a.view === b.view && a.enabled === b.enabled && a.mask === b.mask;
}

export function reducesCoverage({ enabled, mask, expected }: ZoneChange) {
  return enabled && [...mask].some((cell, i) => cell === "0" && (!expected.enabled || expected.mask[i] === "1"));
}
