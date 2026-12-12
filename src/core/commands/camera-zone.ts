import { z } from "zod";
import { BackendError, CommandError, toExecuteError } from "../errors";
import { WRITE_SETTLE_SEC } from "../poll";
import { reducesCoverage, sameZone, zone, zoneChange, zoneValue, type ZoneChange, type ZoneValue } from "../settings-groups/camera-zone";
import { cameraParam, defineCommand } from "../spec";

function validate({ enabled, mask, expected }: ZoneChange): ZoneChange {
  const parsed = zoneChange.safeParse({ enabled, mask, expected });
  if (!parsed.success || mask.length !== expected.mask.length) {
    throw new CommandError("bad_params", "Select at least one square on the current grid. When turning the zone off, keep the saved squares.");
  }
  return parsed.data;
}

function changed(state: "conflict" | "mismatch", actual: ZoneValue): never {
  const coverage = actual.enabled ? `${actual.mask.split("1").length - 1} of ${actual.mask.length} squares active` : "the entire picture";
  throw new CommandError("brand_error", `The camera reports ${coverage}. Reload the zone before saving.`, {
    setting: { state, actual: actual.enabled },
  });
}

export const commands = [
  defineCommand({
    id: "camera.detection_zone.set",
    label: "Save detection zone",
    description: "Save a zone from camera.settings.get (zone). Supply the previous view, enabled and mask in expected. Masks use 1 for active, row by row from the top left of the displayed picture.",
    icon: "grid-3x3",
    params: z.object({ camera: cameraParam, ...zoneChange.shape }),
    effect: "write",
    needs: "detection_zone",
    cameraSettings: true,
    confirmWhen: async (ctx, params) => reducesCoverage(validate(params))
      ? `Motion in excluded squares will no longer trigger detection on ${ctx.camera!.name}.` : null,
    run: async (ctx, params) => {
      const change = validate(params);
      const camera = ctx.camera!;
      const backend = await ctx.backendFor(camera.id);
      const reader = backend.settings?.zone;
      if (!reader || !backend.setDetectionZone) throw new CommandError("not_supported", "This camera cannot save a detection zone.");
      if (!camera.on || !camera.online) throw new CommandError("camera_offline", "This camera is offline or off.");

      const read = async () => {
        ctx.assertCurrent();
        const parsed = zone.safeParse(await reader(camera.id, { fresh: true, verify: true }));
        ctx.assertCurrent();
        if (!parsed.success || parsed.data.camera !== camera.id || parsed.data.stale) {
          throw new CommandError("brand_error", "Could not read the current zone. Reload before saving.");
        }
        const value = zoneValue(parsed.data);
        if (!value) {
          const unavailable = Object.values(parsed.data.fields).some(field => field.availability === "unavailable");
          throw new CommandError(unavailable ? "brand_error" : "not_supported", "This zone cannot be edited.");
        }
        return { snapshot: parsed.data, value };
      };

      // The exact baseline used by confirmWhen must still hold inside the queue.
      const before = await read();
      if (before.value.mask.length !== change.mask.length) throw new CommandError("bad_params", "Wrong detection grid size.");
      if (!sameZone(before.value, change.expected)) changed("conflict", before.value);
      const target = { view: before.value.view, enabled: change.enabled, mask: change.mask };
      let sent = false;
      let actual;
      try {
        ctx.assertCurrent();
        await backend.setDetectionZone(camera.id, change);
        sent = true;
        actual = await read();
        if (!sameZone(target, actual.value) && (await backend.canRecheckSettings?.() ?? true)) {
          await new Promise(resolve => setTimeout(resolve, WRITE_SETTLE_SEC * 1000));
          ctx.assertCurrent();
          if (await backend.canRecheckSettings?.() ?? true) actual = await read();
        }
      } catch (err) {
        const { code, detail } = toExecuteError(err);
        if (code === "not_signed_in" || (!sent && err instanceof BackendError && code !== "network_error" && !detail?.setting)) throw err;
        const reason = detail?.setting?.state === "unverified" ? detail.setting.reason : code === "network_error" ? "timeout" : "read_failed";
        throw new CommandError(code, "Could not verify the zone. Refresh before saving again.", {
          setting: { state: "unverified", reason }, retryAfterSec: detail?.retryAfterSec,
        });
      }
      if (!sameZone(target, actual.value)) changed("mismatch", actual.value);
      return actual.snapshot;
    },
  }),
];
