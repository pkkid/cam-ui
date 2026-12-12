import { z } from "zod";
import { BackendError } from "../errors";
import type { Capability } from "../model";

/** Only readable states can carry a value. Reasons are safe codes, never backend messages. */
export function setting<T extends z.ZodType, Options extends z.ZodRawShape>(value: T, options: Options) {
  return z.discriminatedUnion("availability", [
    z.strictObject({ ...options, availability: z.literal("supported"), value }),
    z.strictObject({ availability: z.literal("read_only"), value, reason: z.enum(["device", "permission", "unverified"]) }),
    z.strictObject({ availability: z.literal("unavailable"), reason: z.enum(["read_failed", "offline", "session_required"]) }),
    z.strictObject({ availability: z.enum(["unknown", "unsupported", "unentitled"]) }),
  ]);
}

export const switchSetting = setting(z.boolean(), {});

export const integerSetting = setting(z.int(), { min: z.int(), max: z.int(), step: z.int().positive() })
  .refine((s) => s.availability !== "supported" || (s.value >= s.min && s.value <= s.max && (s.value - s.min) % s.step === 0));

export function choiceSetting<T extends string>(modes: readonly T[]) {
  const mode = z.enum(modes);
  return setting(mode, { choices: z.array(mode).min(1) })
    .refine((s) => s.availability !== "supported" || (s.choices.includes(s.value) && new Set(s.choices).size === s.choices.length));
}

type Availability = z.infer<typeof switchSetting>["availability"];

export function isVisible(field: { availability: Availability }): boolean {
  return field.availability === "supported" || field.availability === "read_only" || field.availability === "unavailable";
}

/** Recheck in the queue and at dispatch. Use the parsed field's limits, never the caller's. */
export function validateSettingWrite<S extends z.ZodType<{ availability: Availability }>>(
  capabilities: readonly Capability[],
  needs: Capability,
  schema: S,
  current: z.infer<S>,
  value: unknown,
): void {
  const capable = capabilities.includes(needs);
  if (capable && current.availability === "unavailable") {
    throw new BackendError("brand_error", "This setting is temporarily unavailable.");
  }
  if (!capable || current.availability !== "supported") {
    throw new BackendError("not_supported", "This setting cannot be changed.", { capability: needs });
  }
  if (!schema.safeParse({ ...current, value }).success) throw new BackendError("bad_params", "Invalid value for this setting.");
}

export function group<const G extends string, Fields extends z.ZodRawShape>(name: G, fields: Fields) {
  return z.strictObject({
    camera: z.string().min(1),
    group: z.literal(name),
    readAt: z.iso.datetime(),
    stale: z.boolean(),
    fields: z.strictObject(fields),
  });
}
