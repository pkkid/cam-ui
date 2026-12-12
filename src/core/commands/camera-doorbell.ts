import { z } from "zod";
import { CommandError, toExecuteError } from "../errors";
import { WRITE_SETTLE_SEC } from "../poll";
import { checkDoorbellEdit, chimeType, doorbellValue, type DoorbellEdit } from "../settings-groups/camera-doorbell";
import { cameraParam, defineCommand, type CommandContext } from "../spec";
import { readGroup } from "./camera-settings";

async function displayName(ctx: CommandContext) {
  const camera = ctx.camera!;
  return (await ctx.settings.get()).cameras[camera.id]?.name ?? camera.name;
}

async function save(ctx: CommandContext, edit: DoorbellEdit) {
  const { id, capabilities, online, on } = ctx.camera!;
  const backend = await ctx.backendFor(id);
  if (!backend.setDoorbell) throw new CommandError("not_supported", "This camera cannot change doorbell settings.");
  if (!online || !on) throw new CommandError("camera_offline", "This camera is offline or off.");

  const read = async () => {
    ctx.assertCurrent();
    const snapshot = await readGroup(backend, id, "doorbell", { fresh: true, verify: true });
    ctx.assertCurrent();
    if (snapshot.group !== "doorbell" || snapshot.stale) throw new CommandError("brand_error", "Reload doorbell settings.");
    return snapshot;
  };
  const before = await read();
  checkDoorbellEdit(capabilities, before.fields, edit);
  if (edit.expected === edit.value) return before;

  const observed = async () => {
    const snapshot = await read();
    const field = snapshot.fields[edit.key];
    if (!("value" in field)) throw new CommandError("brand_error", "Setting unavailable.");
    return { snapshot, value: field.value };
  };
  let sent = false;
  let actual: Awaited<ReturnType<typeof observed>>;
  try {
    ctx.assertCurrent();
    await backend.setDoorbell(id, edit, ctx.assertCurrent);
    sent = true;
    actual = await observed();
    if (actual.value !== edit.value && (await backend.canRecheckSettings?.() ?? true)) {
      await new Promise(resolve => setTimeout(resolve, WRITE_SETTLE_SEC * 1000));
      ctx.assertCurrent();
      if (await backend.canRecheckSettings?.() ?? true) actual = await observed();
    }
  } catch (err) {
    ctx.assertCurrent();
    const { code, detail } = toExecuteError(err);
    if (code === "not_signed_in" || code === "needs_verification" ||
        (!sent && code !== "network_error" && detail?.setting?.state !== "unverified")) throw err;
    throw new CommandError(code, "Could not verify the change. Refresh doorbell settings.", {
      retryAfterSec: detail?.retryAfterSec,
      setting: { state: "unverified", reason: code === "network_error" ? "timeout" : "read_failed" },
    });
  }
  if (actual.value !== edit.value) {
    throw new CommandError("brand_error", `The camera still reports this setting as ${doorbellValue(actual.value)}.`,
      typeof actual.value === "boolean" ? { setting: { state: "mismatch", actual: actual.value } } : undefined);
  }
  return actual.snapshot;
}

export const commands = [
  defineCommand({
    id: "camera.chime.set",
    label: "Set doorbell chime",
    description: "Select an installed chime choice without playing a test ring. Confirm turning it off.",
    params: z.object({ camera: cameraParam, type: chimeType, expected: chimeType.describe("Last reported chime type.") }),
    effect: "write", needs: "chime", cameraSettings: true,
    confirmWhen: async (ctx, { type }) => type === "off"
      ? `The indoor chime will stay silent when someone rings the doorbell at ${await displayName(ctx)}. Phone alerts stay the same.` : null,
    run: (ctx, { type, expected }) => save(ctx, { key: "chime", value: type, expected }),
  }),
  defineCommand({
    id: "camera.ring_notifications.set",
    label: "Set ring notifications",
    description: "Set phone alerts for doorbell presses only. Confirm turning them off.",
    params: z.object({ camera: cameraParam, enabled: z.boolean(), expected: z.boolean().describe("Last reported ring notification setting.") }),
    effect: "write", needs: "ring_notifications", cameraSettings: true,
    confirmWhen: async (ctx, { enabled }) => enabled ? null
      : `You will stop getting push alerts when someone rings the doorbell at ${await displayName(ctx)}. The indoor chime and other event alerts stay the same.`,
    run: (ctx, { enabled, expected }) => save(ctx, { key: "ringNotifications", value: enabled, expected }),
  }),
];
