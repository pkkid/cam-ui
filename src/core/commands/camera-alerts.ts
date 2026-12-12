import { z } from "zod";
import type { CameraChange } from "../model";
import { cameraParam, defineCommand } from "../spec";
import { saveSwitch } from "./camera-settings";

function recognition(prop: "smoke_alarm" | "co_alarm", label: string) {
  return defineCommand({
    id: `camera.${prop}.set`,
    label: `Set ${label} alarm sound recognition`,
    description: `Listen for a ${label} alarm sound. Turning recognition off needs confirmation. Does not sound a siren.`,
    params: z.object({
      camera: cameraParam,
      enabled: z.boolean(),
      expected: z.boolean().describe("Last confirmed recognition setting from camera.settings.get (alerts)."),
    }),
    effect: "write",
    needs: prop,
    cameraSettings: true,
    invalidates: ["cameras"],
    confirmWhen: async (ctx, { enabled }) => {
      if (enabled) return null;
      const camera = ctx.camera!;
      const name = (await ctx.settings.get()).cameras[camera.id]?.name ?? camera.name;
      return `${name} will stop listening for the ${label} alarm sound. You won’t receive alerts for that sound.`;
    },
    run: async (ctx, { enabled, expected }): Promise<CameraChange> => {
      const camera = ctx.camera!;
      const name = (await ctx.settings.get()).cameras[camera.id]?.name ?? camera.name;
      await saveSwitch(ctx, camera, prop, enabled, expected);
      return {
        camera: camera.id, name, setting: prop === "smoke_alarm" ? "smokeAlarm" : "coAlarm", value: enabled,
        message: `${name} ${enabled ? "listens" : "no longer listens"} for the ${label} alarm sound.`,
      };
    },
  });
}

export const commands = [recognition("smoke_alarm", "smoke"), recognition("co_alarm", "CO")];
