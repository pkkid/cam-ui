import { z } from "zod";
import { BackendError, CommandError, toExecuteError } from "../errors";
import type { CameraChange } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import { detection, detectionNeeds, validateDetection, warningSounds, type DetectionKey, type DetectionValue } from "../settings-groups/camera-detection";
import { cameraParam, defineCommand, type CommandContext } from "../spec";

const labels = {
  motionSensitivity: "Motion sensitivity",
  soundSensitivity: "Sound sensitivity",
  motionTagging: "Motion tagging",
  motionWarning: "Motion warning",
  warningSound: "Warning sound",
};

const display = (v: DetectionValue) => typeof v === "boolean" ? v ? "on" : "off" : String(v);

function unverified(err: unknown): never {
  const { code, detail } = toExecuteError(err);
  if (code === "not_signed_in") throw err;
  throw new CommandError(code, "Could not verify the change. Refresh detection settings.", {
    ...detail, setting: { state: "unverified", reason: code === "network_error" ? "timeout" : "read_failed" },
  });
}

/** Runs in the settings queue. Compare the field, never the group's timestamp or an acknowledgement. */
async function save(ctx: CommandContext, key: DetectionKey, expected: DetectionValue, value: DetectionValue): Promise<CameraChange> {
  const camera = ctx.camera!;
  const backend = await ctx.backendFor(camera.id);
  const read = backend.settings?.detection;
  if (!read || !backend.setDetection) throw new CommandError("not_supported", "This camera cannot change detection settings.");
  if (!camera.on || !camera.online) throw new CommandError("camera_offline", "This camera is offline or off.");
  const current = async () => {
    ctx.assertCurrent();
    const result = detection.safeParse(await read(camera.id, { fresh: true, verify: true }));
    ctx.assertCurrent();
    if (!result.success || result.data.camera !== camera.id || result.data.stale) {
      throw new CommandError("brand_error", "Could not read current detection settings. Refresh and try again.");
    }
    return result.data.fields;
  };
  const fields = await current();
  validateDetection(camera.capabilities, fields, key, value);
  const before = fields[key];
  if (before.availability !== "supported") throw new CommandError("not_supported", "This setting cannot be changed.");
  if (before.value !== expected) {
    throw new CommandError("brand_error", `${labels[key]} changed to ${display(before.value)}. Refresh before saving.`);
  }
  const name = (await ctx.settings.get()).cameras[camera.id]?.name ?? camera.name;
  ctx.assertCurrent();
  if (value !== expected) {
    try {
      await backend.setDetection(camera.id, key, value, expected);
    } catch (err) {
      if (err instanceof BackendError && err.code === "network_error") unverified(err);
      throw err;
    }
    const verify = async () => {
      const actual = (await current())[key];
      if (!("value" in actual)) throw new CommandError("brand_error", "Missing detection setting.");
      return actual.value;
    };
    let actual: DetectionValue;
    try {
      actual = await verify();
      if (actual !== value && (await backend.canRecheckSettings?.() ?? true)) {
        await new Promise(resolve => setTimeout(resolve, WRITE_SETTLE_SEC * 1000));
        ctx.assertCurrent();
        if (await backend.canRecheckSettings?.() ?? true) actual = await verify();
      }
    } catch (err) {
      unverified(err);
    }
    if (actual !== value) {
      throw new CommandError("brand_error", `The camera still reports ${labels[key].toLowerCase()} as ${display(actual)}.`);
    }
  }
  return { camera: camera.id, name, setting: key, value, message: `${labels[key]} on ${name} is ${display(value)}.` };
}

const sensitivity = (key: "motionSensitivity" | "soundSensitivity") => defineCommand({
  id: `camera.${detectionNeeds[key]}.set`,
  label: `Set ${labels[key].toLowerCase()}`,
  description: "Use the current value, bounds and step from the detection settings. Lowering sensitivity requires confirmation.",
  cameraSettings: true, needs: detectionNeeds[key], effect: "write",
  params: z.object({ camera: cameraParam, expected: z.int(), value: z.int() }),
  confirmWhen: async (_, { expected, value }) => value < expected
    ? `Lowering ${labels[key].toLowerCase()} from ${expected} to ${value} may cause missed events and alerts.` : null,
  run: (ctx, { expected, value }) => save(ctx, key, expected, value),
});

export const commands = [
  sensitivity("motionSensitivity"),
  sensitivity("soundSensitivity"),
  defineCommand({
    id: "camera.motion_tagging.set", label: "Set motion tagging",
    cameraSettings: true, needs: "motion_tagging", effect: "write",
    params: z.object({ camera: cameraParam, expected: z.boolean(), enabled: z.boolean() }),
    run: (ctx, { expected, enabled }) => save(ctx, "motionTagging", expected, enabled),
  }),
  defineCommand({
    id: "camera.motion_warning.enable", label: "Enable motion warning",
    cameraSettings: true, needs: "motion_warning", effect: "disruptive",
    params: z.object({ camera: cameraParam, expected: z.boolean() }),
    confirmMessage: () => "The camera will play an audible warning when it detects motion. People nearby will hear it.",
    run: (ctx, { expected }) => save(ctx, "motionWarning", expected, true),
  }),
  defineCommand({
    id: "camera.motion_warning.disable", label: "Disable motion warning",
    cameraSettings: true, needs: "motion_warning", effect: "write",
    params: z.object({ camera: cameraParam, expected: z.boolean() }),
    run: (ctx, { expected }) => save(ctx, "motionWarning", expected, false),
  }),
  defineCommand({
    id: "camera.warning_sound.set", label: "Set warning sound",
    description: "Select a supported sound without playing it or enabling warnings.",
    cameraSettings: true, needs: "warning_sound", effect: "write",
    params: z.object({ camera: cameraParam, expected: z.enum(warningSounds), sound: z.enum(warningSounds) }),
    run: (ctx, { expected, sound }) => save(ctx, "warningSound", expected, sound),
  }),
];
