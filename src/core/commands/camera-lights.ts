import { z } from "zod";
import { CommandError, toExecuteError } from "../errors";
import { WRITE_SETTLE_SEC } from "../poll";
import { checkPolicy, currentPolicy, lightPolicy, lights, samePolicy, type LightPolicy } from "../settings-groups/camera-lights";
import { cameraParam, defineCommand } from "../spec";

function narrows(before: LightPolicy, after: LightPolicy) {
  if (before.mode === "manual") return false;
  if (after.mode === "manual") return true;
  if (after.trigger === "all_motion") return false;
  if (before.trigger !== after.trigger) return true;
  return before.custom.some(t => !after.custom.includes(t));
}

export const commands = [
  defineCommand({
    id: "camera.light_policy.set",
    label: "Set lighting policy",
    description: "Saves brightness and automatic lighting rules without switching the lamp. Include the previous policy from camera.settings.get.",
    icon: "lightbulb",
    effect: "write",
    needs: "light_policy",
    cameraSettings: true,
    params: z.object({ camera: cameraParam, policy: lightPolicy, expected: lightPolicy }),
    confirmWhen: async (ctx, { camera, expected, policy }) => {
      if (policy.trigger !== "all_motion") ctx.require(ctx.camera!, "light_smart");
      if (policy.ambient !== undefined) ctx.require(ctx.camera!, "ambient_light");
      if (!narrows(expected, policy)) return null;
      const name = (await ctx.settings.get()).cameras[camera]?.name ?? ctx.camera!.name;
      return policy.mode === "manual"
        ? `Motion will no longer turn on the light at ${name}.`
        : `Some motion may no longer turn on the light at ${name}.`;
    },
    run: async (ctx, { camera, policy, expected }) => {
      const backend = await ctx.backendFor(camera);
      const reader = backend.settings?.lights;
      const target = ctx.camera!;
      if (!backend.setLightPolicy || !reader) throw new CommandError("not_supported", "This camera cannot change its lighting policy.");
      if (!target.online || !target.on) throw new CommandError("camera_offline", "This camera is offline or off.");
      const read = async () => {
        ctx.assertCurrent();
        const result = lights.safeParse(await reader(camera, { fresh: true, verify: true }));
        ctx.assertCurrent();
        if (!result.success || result.data.camera !== camera || result.data.stale) {
          throw new CommandError("brand_error", "Could not read current lighting settings.");
        }
        return result.data;
      };
      const before = await read();
      checkPolicy(target.capabilities, before.fields, policy, expected);
      if (samePolicy(policy, expected)) return before;

      let sent = false;
      try {
        ctx.assertCurrent();
        await backend.setLightPolicy(camera, policy, expected, ctx.assertCurrent);
        sent = true;
        const verify = async () => {
          const result = await read();
          const actual = currentPolicy(result.fields);
          if (!actual) throw new CommandError("brand_error", "Lighting is unavailable.");
          return samePolicy(actual, policy) ? result : null;
        };
        let verified = await verify();
        if (!verified && (await backend.canRecheckSettings?.() ?? true)) {
          await new Promise(resolve => setTimeout(resolve, WRITE_SETTLE_SEC * 1000));
          if (await backend.canRecheckSettings?.() ?? true) verified = await verify();
        }
        if (verified) return verified;
      } catch (err) {
        const { code, detail } = toExecuteError(err);
        if (code === "not_signed_in" || (!sent && code !== "network_error" && !detail?.setting)) throw err;
        throw new CommandError(code, "Could not verify lighting. Refresh to check the saved settings.", {
          ...detail, setting: detail?.setting ?? { state: "unverified", reason: code === "network_error" ? "timeout" : "read_failed" },
        });
      }
      throw new CommandError("brand_error", "The camera reports different lighting settings. Reload before saving.");
    },
  }),
];
