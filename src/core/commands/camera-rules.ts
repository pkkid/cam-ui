import { z } from "zod";
import { CommandError, toExecuteError } from "../errors";
import { WRITE_SETTLE_SEC } from "../poll";
import { checkDraft, differences, rules, ruleValues, valuesOf } from "../settings-groups/camera-rules";
import { cameraParam, defineCommand } from "../spec";

export const commands = [
  defineCommand({
    id: "camera.rules.set",
    label: "Save event rules",
    description: "Save recording and notification choices from camera.settings.get (rules). Pass the previous values as expected.",
    params: z.object({ camera: cameraParam, expected: ruleValues, value: ruleValues }),
    needs: "event_rules",
    effect: "write",
    cameraSettings: true,
    invalidates: ["cameras"],
    confirmWhen: async (ctx, { expected, value }) => {
      // The queued read must match expected, so a forged baseline cannot bypass confirmation.
      const recording = (expected.motion && !value.motion) || (expected.sound && !value.sound) ||
        (expected.mode === "all" && value.mode === "smart") || expected.record.some(t => !value.record.includes(t));
      const alerts = expected.notify.some(t => !value.notify.includes(t));
      if (!recording && !alerts) return null;
      const effect = recording && alerts ? "record fewer events and send fewer alerts" : recording ? "record fewer events" : "send fewer alerts";
      return `${ctx.camera!.name} may ${effect}. Motion detection and the notifications switch will stay as they are.`;
    },
    run: async (ctx, { camera, expected, value }) => {
      const backend = await ctx.backendFor(camera);
      const reader = backend.settings?.rules;
      if (!reader || !backend.setRules) throw new CommandError("not_supported", "Event rules are not available.");
      if (!ctx.camera!.online || !ctx.camera!.on) throw new CommandError("camera_offline", "This camera is offline or off.");
      const read = async () => {
        ctx.assertCurrent();
        const result = rules.safeParse(await reader(camera, { fresh: true, verify: true }));
        ctx.assertCurrent();
        if (!result.success || result.data.camera !== camera || result.data.stale || !valuesOf(result.data.fields)) {
          throw new CommandError("brand_error", "Could not read current event rules.");
        }
        return result.data;
      };
      const before = await read();
      checkDraft(before.fields, expected, value);
      if (!differences(expected, value).length) return before;
      ctx.assertCurrent();
      try {
        await backend.setRules(camera, expected, value, ctx.assertCurrent);
        let actual = await read();
        if (differences(valuesOf(actual.fields)!, value).length && (await backend.canRecheckSettings?.() ?? true)) {
          await new Promise(resolve => setTimeout(resolve, WRITE_SETTLE_SEC * 1000));
          if (await backend.canRecheckSettings?.() ?? true) actual = await read();
        }
        const observed = valuesOf(actual.fields)!;
        const mismatch = differences(observed, value);
        if (!mismatch.length) return actual;
        const report = [...new Set([...differences(expected, value), ...mismatch])].map(key => {
          const v = observed[key];
          if (Array.isArray(v)) return `${key} includes ${v.map(t => t.replaceAll("_", " ")).join(", ") || "no types"}`;
          return `${key} is ${typeof v === "boolean" ? (v ? "on" : "off") : v}`;
        });
        throw new CommandError("brand_error", `Could not verify all changes. The camera reports ${report.join(" and ")}.`,
          { setting: { state: "unverified", reason: "partial" } });
      } catch (err) {
        ctx.assertCurrent();
        if (err instanceof CommandError && err.detail?.setting) throw err;
        const { code, detail } = toExecuteError(err);
        if (code === "not_signed_in" || code === "not_supported" || code === "rate_limited") throw err;
        throw new CommandError(code, "Could not verify event rules. Refresh before trying again.", {
          setting: { state: "unverified", reason: detail?.setting?.state === "unverified" ? detail.setting.reason :
            code === "network_error" ? "timeout" : "read_failed" },
        });
      }
    },
  }),
];
