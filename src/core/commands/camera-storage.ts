import { z } from "zod";
import type { Backend } from "../backend";
import { CommandError, toExecuteError } from "../errors";
import { WRITE_SETTLE_SEC } from "../poll";
import { baseline, checkRecording, recording, storage, type Recording, type Storage } from "../settings-groups/camera-storage";
import { isVisible } from "../settings-groups/field";
import { cameraParam, defineCommand, type CommandContext } from "../spec";

export async function readStorage(ctx: CommandContext, backend: Backend, camera: string, verify = false): Promise<Storage> {
  ctx.assertCurrent();
  if (!backend.settings?.storage) throw new CommandError("not_supported", "This camera cannot report microSD storage.");
  const result = storage.safeParse(await backend.settings.storage(camera, verify ? { fresh: true, verify } : { fresh: true }));
  ctx.assertCurrent();
  if (!result.success || result.data.camera !== camera || result.data.stale) {
    throw new CommandError("brand_error", "Could not read current microSD settings. Refresh and try again.");
  }
  if (!isVisible(result.data.fields.status)) throw new CommandError("not_supported", "Card status is not available for this camera.");
  return result.data;
}

function unverified(err: unknown): never {
  const { code, detail } = toExecuteError(err);
  if (code === "not_signed_in" || code === "needs_verification") throw err;
  throw new CommandError(code, "Could not verify local recording. Refresh to check the card.", {
    setting: detail?.setting?.state === "unverified" ? detail.setting
      : { state: "unverified", reason: code === "network_error" ? "timeout" : "read_failed" },
    retryAfterSec: detail?.retryAfterSec,
  });
}

function matches({ fields: { enabled, mode } }: Storage, next: Recording) {
  return "value" in enabled && "value" in mode && enabled.value === next.enabled && mode.value === next.mode;
}

export const commands = [
  defineCommand({
    id: "camera.sd.get",
    label: "Get microSD card details",
    description: "Read card status, space in MB, card revision and local recording settings.",
    icon: "hard-drive", effect: "query", needs: "sd_card", cameraSettings: true,
    params: z.object({ camera: cameraParam }),
    run: async (ctx, { camera }) => readStorage(ctx, await ctx.backendFor(camera), camera),
  }),
  defineCommand({
    id: "camera.sd_recording.set",
    label: "Set microSD recording",
    description: "Set local recording independently of cloud events. Confirm stopping or switching to events only.",
    icon: "hard-drive", effect: "write", needs: "sd_recording", cameraSettings: true,
    params: z.object({
      camera: cameraParam,
      ...recording.shape,
      expected: baseline.describe("The cardRevision, enabled and mode values from camera.sd.get."),
    }),
    confirmWhen: async (ctx, { enabled, mode, expected }) => {
      if (!enabled) return `${ctx.camera!.name} will stop saving video to its microSD card. Cloud event recording and alerts will stay the same.`;
      if (mode === "events_only" && expected.mode === "continuous") {
        return `${ctx.camera!.name} will stop saving video between events on its microSD card. Cloud event recording and alerts will stay the same.`;
      }
      return null;
    },
    run: async (ctx, { camera, enabled, mode, expected }) => {
      const backend = await ctx.backendFor(camera);
      if (!backend.setSdRecording) throw new CommandError("not_supported", "This camera cannot change local recording.");
      if (!ctx.camera!.online || !ctx.camera!.on) throw new CommandError("camera_offline", "This camera is offline or off.");
      const next = { enabled, mode };
      const before = await readStorage(ctx, backend, camera, true);
      checkRecording(camera, ctx.camera!.capabilities, before, expected, next);
      if (matches(before, next)) return before;

      ctx.assertCurrent();
      try {
        await backend.setSdRecording(camera, expected, next);
      } catch (err) {
        const { code, detail } = toExecuteError(err);
        if (code === "network_error" || detail?.setting?.state === "unverified") unverified(err);
        throw err;
      }
      const verify = async () => {
        const snapshot = await readStorage(ctx, backend, camera, true);
        const { cardRevision, status, enabled, mode } = snapshot.fields;
        if (!("value" in cardRevision) || cardRevision.value !== expected.cardRevision ||
            !("value" in status) || status.value !== "ready" || !("value" in enabled) || !("value" in mode)) {
          throw new CommandError("brand_error", "The card changed or cannot be read.");
        }
        return snapshot;
      };
      let actual: Storage;
      try {
        actual = await verify();
        if (!matches(actual, next) && (await backend.canRecheckSettings?.() ?? true)) {
          await new Promise(resolve => setTimeout(resolve, WRITE_SETTLE_SEC * 1000));
          ctx.assertCurrent();
          if (await backend.canRecheckSettings?.() ?? true) actual = await verify();
        }
      } catch (err) {
        unverified(err);
      }
      if (!matches(actual, next)) {
        const { enabled, mode } = actual.fields;
        const reported = "value" in mode && mode.value === "continuous" ? "Continuous" : "Events only";
        const on = "value" in enabled && enabled.value;
        const partial = on !== expected.enabled || ("value" in mode && mode.value !== expected.mode);
        throw new CommandError("brand_error", `Could not verify the change. The camera reports local recording ${on ? "on" : "off"} with ${reported} selected.`,
          partial ? { setting: { state: "unverified", reason: "partial" } } : undefined);
      }
      return actual;
    },
  }),
];
