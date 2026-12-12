import { z } from "zod";
import type { Backend } from "../backend";
import { BackendError, CommandError, toExecuteError } from "../errors";
import type { Camera, SettingsGroup, SettingsSnapshot } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import { settingsGroup, settingsSnapshot } from "../settings-groups";
import { isVisible, switchSetting, validateSettingWrite } from "../settings-groups/field";
import { cameraParam, type CommandContext, defineCommand } from "../spec";

/** Validate at the boundary, including the two parts of the requested identity. */
export async function readGroup(backend: Backend, camera: string, group: SettingsGroup, options: { fresh: boolean; verify?: true }): Promise<SettingsSnapshot> {
  const read = backend.settings?.[group];
  if (!read) throw new CommandError("not_supported", "This camera does not offer these settings.");
  const parsed = settingsSnapshot.safeParse(await read(camera, options));
  if (!parsed.success || parsed.data.camera !== camera || parsed.data.group !== group) {
    throw new CommandError("brand_error", "Could not read settings for this camera.");
  }
  if (!Object.values(parsed.data.fields).some(isVisible)) {
    throw new CommandError("not_supported", "This camera does not offer these settings.");
  }
  return parsed.data;
}

export const commands = [
  defineCommand({
    id: "camera.settings.get",
    label: "Get camera settings",
    description: "Reads one camera settings group. Pass fresh to refresh its values.",
    icon: "settings",
    params: z.object({
      camera: cameraParam,
      group: settingsGroup,
      fresh: z.boolean().optional().describe("Read again even if the camera settings are cached."),
    }),
    effect: "query",
    needs: null,
    cameraSettings: true,
    run: async (ctx, { camera, group, fresh }) => {
      const backend = await ctx.backendFor(camera);
      ctx.assertCurrent();
      return readGroup(backend, camera, group, { fresh: fresh === true });
    },
  }),
];

type Switch = "notifications" | "motion_detection" | "smoke_alarm" | "co_alarm";

function unverified(err: unknown): never {
  if (err instanceof BackendError && err.code === "not_signed_in") throw err;
  const { code, detail } = toExecuteError(err);
  const reason = code === "network_error" ? "timeout" : "read_failed";
  throw new CommandError(code, "Could not verify the change. Refresh settings before trying again.", {
    ...detail, setting: detail?.setting ?? { state: "unverified", reason },
  });
}

/** Inside the engine's camera queue. Acknowledgement is never readback. */
export async function saveSwitch(ctx: CommandContext, camera: Camera, prop: Switch, enabled: boolean, expected?: boolean): Promise<void> {
  const backend = await ctx.backendFor(camera.id);
  ctx.assertCurrent();
  if (!backend.setProperty) throw new CommandError("not_supported", "This camera cannot change that setting.");
  if (!camera.online || !camera.on) throw new CommandError("camera_offline", "This camera is offline or off.");
  const group = prop === "motion_detection" ? "detection" : "alerts";
  const read = async () => {
    ctx.assertCurrent();
    const snapshot = await readGroup(backend, camera.id, group, { fresh: true, verify: true });
    ctx.assertCurrent();
    if (snapshot.stale) throw new CommandError("brand_error", "Settings are out of date. Refresh and try again.");
    if (snapshot.group === "alerts") {
      const key = prop === "smoke_alarm" ? "smokeAlarm" : prop === "co_alarm" ? "coAlarm" : "notifications";
      return snapshot.fields[key] ?? { availability: "unsupported" } as const;
    }
    if (snapshot.group === "detection") return snapshot.fields.motionDetection;
    throw new CommandError("brand_error", "Could not read the setting.");
  };

  // Older backends expose only the summary. Preserve their existing setter,
  // but never accept a draft whose baseline we cannot verify.
  if (!backend.settings && expected === undefined) return backend.setProperty(camera.id, prop, enabled);
  const before = await read();
  validateSettingWrite(camera.capabilities, prop, switchSetting, before, enabled);
  if ("value" in before && expected !== undefined && before.value !== expected) {
    throw new CommandError("brand_error", "This setting changed. Reload before saving.", { setting: { state: "conflict", actual: before.value } });
  }

  ctx.assertCurrent();
  try {
    await backend.setProperty(camera.id, prop, enabled);
  } catch (err) {
    if (err instanceof BackendError && (err.code === "network_error" || err.detail?.setting)) unverified(err);
    throw err;
  }
  const verify = async () => {
    const field = await read();
    if (!("value" in field)) throw new CommandError("brand_error", "Could not read the setting.");
    return field.value;
  };
  let actual: boolean;
  try {
    actual = await verify();
    if (actual !== enabled && (await backend.canRecheckSettings?.() ?? true)) {
      await new Promise((resolve) => setTimeout(resolve, WRITE_SETTLE_SEC * 1000));
      ctx.assertCurrent();
      if (await backend.canRecheckSettings?.() ?? true) actual = await verify();
    }
  } catch (err) {
    unverified(err);
  }
  if (actual !== enabled) {
    throw new CommandError("brand_error", `The camera still reports this setting as ${actual ? "on" : "off"}.`, {
      setting: { state: "mismatch", actual },
    });
  }
}
