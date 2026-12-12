import { z } from "zod";
import { type Backend, onSession } from "../backend";
import { BackendError, CommandError, toExecuteError } from "../errors";
import type { Camera, CameraChange } from "../model";
import { WRITE_SETTLE_SEC } from "../poll";
import {
  checkImageEdit, imageCapabilities, type ImageFields, type ImageKey, type ImageUpdate,
  infraredModes, nightModes, switchModes,
} from "../settings-groups/camera-image";
import { type AnyCommand, cameraParam, type CommandContext, defineCommand } from "../spec";
import type { CameraSetting } from "../streams";
import { readGroup } from "./camera-settings";

type Value = boolean | string;

async function nameOf(ctx: CommandContext, camera: Camera) {
  return (await ctx.settings.get()).cameras[camera.id]?.name ?? camera.name;
}

/** Preserve the existing property and session routes. Never start a session to edit a setting. */
async function send(ctx: CommandContext, backend: Backend, camera: Camera, key: ImageKey, value: Value) {
  const cap = imageCapabilities[key];
  const unsupported = () => new CommandError("not_supported", "This setting cannot be changed.", { capability: cap });
  if (onSession(backend, cap)) {
    if (!ctx.streams.setting) throw unsupported();
    const status = await ctx.streams.status(camera.id, [camera]);
    ctx.assertCurrent();
    if (!status.some(s => s.camera === camera.id && s.state === "live")) {
      throw new CommandError("camera_offline", "A live connection is needed to change this setting.");
    }
    // checkImageEdit validated the value against this field's schema and current choices.
    return ctx.streams.setting(camera.id, { name: cap, value } as CameraSetting);
  }
  if (cap === "night_vision" || cap === "status_light" || cap === "flip") {
    if (!backend.setProperty) throw unsupported();
    return backend.setProperty(camera.id, cap, value);
  }
  if (!backend.setImage || cap === "logo") throw unsupported();
  return backend.setImage(camera.id, { key, value } as ImageUpdate);
}

function unverified(error: unknown): never {
  const { code } = toExecuteError(error);
  if (code === "not_signed_in") throw error;
  throw new CommandError(code, "Could not verify the change. Refresh before trying again.", {
    setting: { state: "unverified", reason: code === "network_error" ? "timeout" : "read_failed" },
  });
}

async function save(ctx: CommandContext, camera: Camera, key: ImageKey, value: Value, expected?: Value) {
  const backend = await ctx.backendFor(camera.id);
  ctx.assertCurrent();
  if (!camera.online || !camera.on) throw new CommandError("camera_offline", "This camera is offline or off.");
  const read = async (): Promise<ImageFields> => {
    ctx.assertCurrent();
    const snapshot = await readGroup(backend, camera.id, "image", { fresh: true, verify: true });
    ctx.assertCurrent();
    if (snapshot.group !== "image" || snapshot.stale) throw new CommandError("brand_error", "Reload the image settings.");
    return snapshot.fields;
  };
  const before = await read();
  const field = before[key];
  if (field.availability === "unavailable" && field.reason !== "read_failed") {
    throw new CommandError("camera_offline", field.reason === "session_required" ? "A live connection is needed." : "This camera is offline.");
  }
  checkImageEdit(camera.capabilities, before, key, value);
  if ("value" in field && expected !== undefined && field.value !== expected) {
    throw new CommandError("brand_error", `This setting changed to ${display(field.value)}. Reload before saving.`,
      typeof field.value === "boolean" ? { setting: { state: "conflict", actual: field.value } } : undefined);
  }
  ctx.assertCurrent();
  try {
    await send(ctx, backend, camera, key, value);
  } catch (error) {
    if (error instanceof BackendError && (error.code === "network_error" || error.code === "stream_error")) unverified(error);
    throw error;
  }

  const observed = async () => {
    const current = (await read())[key];
    if (!("value" in current)) throw new CommandError("brand_error", "Setting unavailable.");
    return current.value;
  };
  let actual: Value;
  try {
    actual = await observed();
    if (actual !== value && (await backend.canRecheckSettings?.() ?? true)) {
      await new Promise(resolve => setTimeout(resolve, WRITE_SETTLE_SEC * 1000));
      ctx.assertCurrent();
      if (await backend.canRecheckSettings?.() ?? true) actual = await observed();
    }
  } catch (error) {
    unverified(error);
  }
  if (actual !== value) {
    throw new CommandError("brand_error", `The camera still reports this setting as ${display(actual)}.`,
      typeof actual === "boolean" ? { setting: { state: "mismatch", actual } } : undefined);
  }
}

const display = (value: Value) => typeof value === "boolean" ? value ? "on" : "off" : value;

function command(key: ImageKey, title: string, icon: string, description: string, schema: z.ZodType<Value> = z.boolean()): AnyCommand {
  const needs = imageCapabilities[key];
  const param = key === "flipped" ? "flipped" : schema instanceof z.ZodEnum ? "mode" : "enabled";
  return defineCommand({
    id: `camera.${needs}.set`,
    label: key === "flipped" ? "Flip picture" : `Set ${title.toLowerCase()}`,
    icon, description,
    params: z.object({ camera: cameraParam, [param]: schema, expected: schema.optional().describe("Last confirmed value. Reject the edit if it has changed.") }),
    effect: "write",
    needs,
    cameraSettings: true,
    invalidates: ["cameras"],
    ...(key === "recordSound" ? {
      confirmWhen: async (ctx: CommandContext, p: Record<string, unknown>) => p.enabled ? null :
        `New recordings on ${await nameOf(ctx, ctx.camera!)} will have no sound. Live listening and sound detection stay unchanged.`,
    } : {}),
    run: async (ctx, params): Promise<CameraChange> => {
      const camera = ctx.camera!;
      const value = params[param] as Value;
      await save(ctx, camera, key, value, params.expected as Value | undefined);
      const name = await nameOf(ctx, camera);
      const result = key === "flipped" ? (value ? "flipped" : "upright") : key === "logo" ? (value ? "shown" : "hidden") : display(value);
      return { camera: camera.id, name, setting: key, value, message: `${title} ${result} for ${name}.` };
    },
  });
}

export const commands = [
  command("nightVision", "Night vision", "moon", "Set night vision to automatic, always on or off.", z.enum(nightModes)),
  command("nightSwitch", "Night vision threshold", "sunset", "Choose when automatic night vision starts.", z.enum(switchModes)),
  command("infrared", "Infrared lights", "sun", "Choose infrared illumination for night vision.", z.enum(infraredModes)),
  command("statusLight", "Status light", "lightbulb", "Turn the camera status light on or off."),
  command("flipped", "Picture", "flip-vertical", "Rotate the picture 180 degrees for an upside-down camera."),
  command("logo", "Logo", "stamp", "Show or hide the camera logo. Requires a live session."),
  command("timestamp", "Timestamp", "clock", "Show or hide the timestamp on the picture."),
  command("recordSound", "Recorded sound", "audio-lines", "Include camera audio in recordings. Turning it off requires confirmation."),
];
