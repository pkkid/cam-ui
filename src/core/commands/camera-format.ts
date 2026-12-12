import { z } from "zod";
import { CommandError, toExecuteError } from "../errors";
import { checkFormat } from "../settings-groups/camera-format";
import { defineCommand } from "../spec";
import { readStorage } from "./camera-storage";

export const commands = [
  defineCommand({
    id: "camera.sd.format",
    label: "Format card",
    description: "Permanently erase the demo card’s local recordings. Read camera.sd.get first. Never retry automatically.",
    icon: "hard-drive", effect: "destructive", needs: "sd_format", access: "full",
    demoOnly: true, cameraSettings: true,
    params: z.object({
      // Preserve the original spelling so even leading spaces fail the window's name check.
      camera: z.string().min(1).describe("A camera id or exact name. In the window use its displayed name."),
      cardRevision: z.int().positive().describe("Current cardRevision from camera.sd.get for this camera."),
    }),
    confirmMessage: async ctx => {
      const camera = ctx.camera!;
      const name = (await ctx.settings.get()).cameras[camera.id]?.name ?? camera.name;
      return `This permanently erases all recordings on the microSD card in ${name}. Only the demo card will change.`;
    },
    run: async (ctx, { camera, cardRevision }) => {
      const backend = await ctx.backendFor(camera);
      if (!backend.formatSd) throw new CommandError("not_supported", "This camera cannot format a card.");
      const target = ctx.camera!;
      const before = await readStorage(ctx, backend, camera, true);
      const { total } = checkFormat(target, before, cardRevision);
      // The window's typed confirmation uses the exact display name, including a local rename.
      const name = (await ctx.settings.get()).cameras[camera]?.name ?? target.name;
      if (!ctx.cameraRef || (ctx.surface === "ui" && ctx.cameraRef !== name) || (await ctx.resolve(ctx.cameraRef)).id !== camera) {
        throw new CommandError("bad_params", "The camera name changed. Refresh card status.");
      }
      await ctx.reauthorize();
      try {
        const revision = await backend.formatSd(target, cardRevision);
        const after = await readStorage(ctx, backend, camera, true);
        const actual = checkFormat(target, after, revision);
        if (revision !== cardRevision && actual.total === total && actual.free === total) return after;
      } catch (error) {
        const { code } = toExecuteError(error);
        if (code === "not_signed_in" || code === "needs_verification" || code === "not_supported" || code === "camera_offline") throw error;
        if (code === "network_error") throw new CommandError(code, "Formatting was interrupted. Refresh card status before taking any further action.",
          { setting: { state: "unverified", reason: "timeout" } });
      }
      throw new CommandError("brand_error", "Could not verify formatting. Refresh card status before taking any further action.",
        { setting: { state: "unverified", reason: "read_failed" } });
    },
  }),
];
