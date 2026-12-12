import { z } from "zod";
import { CommandError, toExecuteError } from "../errors";
import { WRITE_SETTLE_SEC } from "../poll";
import { checkPan, pan, panCapabilities, position, revision, type PanChange, type PanSnapshot } from "../settings-groups/camera-pan";
import { cameraParam, type CommandContext, defineCommand } from "../spec";

function verified(before: PanSnapshot, after: PanSnapshot, change: Exclude<PanChange, { key: "reset" }>) {
  const field = after.fields[change.key];
  if (!("value" in field) || field.value !== change.value) return false;
  return change.key !== "scan" || (after.maskRevision === before.maskRevision &&
    after.zoneEnabled === (change.value ? false : before.zoneEnabled));
}

async function save(ctx: CommandContext, expected: string, change: PanChange) {
  const camera = ctx.camera!;
  const backend = await ctx.backendFor(camera.id);
  const reader = backend.settings?.pan;
  if (!reader || !backend.setPan) throw new CommandError("not_supported", "Pan settings are not available.");
  if (!camera.on || !camera.online) throw new CommandError("camera_offline", "This camera is offline or off.");
  const read = async () => {
    ctx.assertCurrent();
    const parsed = pan.safeParse(await reader(camera.id, { fresh: true, verify: true }));
    ctx.assertCurrent();
    if (!parsed.success || parsed.data.camera !== camera.id || parsed.data.stale) {
      throw new CommandError("brand_error", "Could not read current Pan settings.");
    }
    return parsed.data;
  };
  const before = await read();
  checkPan(camera.capabilities, before, expected, change);
  ctx.assertCurrent();
  try {
    await backend.setPan(camera.id, expected, change, ctx.assertCurrent);
    if (change.key === "reset") return { camera: camera.id, message: "Position reset requested." };
    let actual = await read();
    if (!verified(before, actual, change) && (await backend.canRecheckSettings?.() ?? true)) {
      await new Promise(resolve => setTimeout(resolve, WRITE_SETTLE_SEC * 1000));
      ctx.assertCurrent();
      if (await backend.canRecheckSettings?.() ?? true) actual = await read();
    }
    if (verified(before, actual, change)) return actual;
    const field = actual.fields[change.key];
    const reported = "value" in field ? `The camera reports ${change.key} as ${field.value}.` : "The setting is unavailable.";
    throw new CommandError("brand_error", `Could not verify the change. ${reported} Reload before trying again.`,
      { setting: { state: "unverified", reason: "partial" } });
  } catch (err) {
    ctx.assertCurrent();
    if (err instanceof CommandError && err.detail?.setting) throw err;
    const { code, detail } = toExecuteError(err);
    if (code === "not_signed_in" || code === "not_supported" || code === "camera_offline") throw err;
    throw new CommandError(code, "Could not verify the change. Reload Pan settings before trying again.", {
      retryAfterSec: detail?.retryAfterSec, setting: { state: "unverified", reason: detail?.setting?.state === "unverified"
        ? detail.setting.reason : code === "network_error" ? "timeout" : "read_failed" },
    });
  }
}

const base = { effect: "write", cameraSettings: true } as const;
const params = { camera: cameraParam, expected: revision };

export const commands = [
  defineCommand({
    ...base, id: "camera.ptz_tracking.set", label: "Track motion", needs: panCapabilities.tracking,
    params: z.object({ ...params, enabled: z.boolean() }),
    run: (ctx, p) => save(ctx, p.expected, { key: "tracking", value: p.enabled }),
  }),
  defineCommand({
    ...base, id: "camera.ptz_speed.set", label: "Set rotation speed", needs: panCapabilities.speed,
    params: z.object({ ...params, speed: z.int() }),
    run: (ctx, p) => save(ctx, p.expected, { key: "speed", value: p.speed }),
  }),
  defineCommand({
    ...base, id: "camera.ptz_home_position.set", label: "Set Home position", needs: panCapabilities.home,
    params: z.object({ ...params, position }),
    run: (ctx, p) => save(ctx, p.expected, { key: "home", value: p.position }),
  }),
  defineCommand({
    ...base, id: "camera.ptz_scan.set", label: "Change Pan Scan", needs: panCapabilities.scan,
    params: z.object({ ...params, enabled: z.boolean() }),
    confirmWhen: async (ctx, p) => p.enabled
      ? `${ctx.camera!.name} will cycle through saved positions and may miss motion between visits. Pan Scan turns off the detection zone and keeps its squares. Turn the zone back on yourself after scanning stops.`
      : `${ctx.camera!.name} will stop visiting the other positions. The detection zone will stay off.`,
    run: (ctx, p) => save(ctx, p.expected, { key: "scan", value: p.enabled }),
  }),
  defineCommand({
    ...base, id: "camera.ptz.reset", label: "Reset position", needs: panCapabilities.reset,
    params: z.object(params),
    confirmWhen: async ctx => `${ctx.camera!.name} will move to the default angle and may miss motion in the current view. The saved Home position stays the same.`,
    run: (ctx, p) => save(ctx, p.expected, { key: "reset" }),
  }),
];
