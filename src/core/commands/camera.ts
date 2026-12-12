/**
 * camera: the cameras every signed-in brand lists, with the app's local
 * choices (local name, wall order, group, hidden) and their stream state.
 * M1 has the reads, M3 `camera.import`, M4 the controls (rename, power,
 * restart, the settings, lights and siren), each through the backend's
 * `setProperty` or `runAction`. M6 sends night vision, the status light,
 * flip and the logo over the camera's stream session instead
 * (`ctx.streams.setting`) when the backend routes them there (`onSession`).
 * See docs/architecture/commands.md#camera.
 */

import { z } from "zod";
import { onSession } from "../backend";
import { CommandError } from "../errors";
import type { AppSettings, BrandId, Camera, CameraAction, CameraChange, CameraId, CameraProperty, Capability, CameraState, CameraView, StreamStatus } from "../model";
import { POLL } from "../poll";
import { type AnyCommand, type CommandContext, cameraParam, defineCommand } from "../spec";
import type { CameraSetting } from "../streams";
import { saveSwitch } from "./camera-settings";

/**
 * A camera's state when the stream server does not report it: from the brand's view of the camera.
 * `missing`: a supported camera its brand gave no complete stream source for ("Missing connection
 * details"); it cannot play, so `unsupported`, which the wall tells apart by its preferred path.
 */
function cameraState(camera: Camera, stream: StreamStatus | undefined, missing: boolean): CameraState {
  if (stream) return stream.state;
  // No stream path the app can play it on.
  if (camera.path.preferred === null) return "unsupported";
  if (!camera.online) return "offline";
  if (!camera.on) return "off";
  if (missing) return "unsupported";
  return "connecting";
}

/**
 * The cameras a stream server has no source for, from the sources its brands gave
 * (`StreamServer.served`). Empty when the server does not say or does not know.
 */
async function withoutSource(ctx: CommandContext, cameras: readonly Camera[]): Promise<Set<CameraId>> {
  const served = ctx.streams.served ? await ctx.streams.served().catch(() => null) : null;
  if (!served) return new Set();
  const have = new Set(served);
  return new Set(cameras.filter((c) => c.path.preferred !== null && !have.has(c.id)).map((c) => c.id));
}

/** A camera with its local prefs and stream state. `missing`: no complete stream source (see cameraState). */
export function cameraView(camera: Camera, settings: AppSettings, stream?: StreamStatus, missing = false): CameraView {
  const prefs = settings.cameras[camera.id] ?? {};
  const localName = prefs.name ?? null;
  // A group that no longer exists is no group.
  const group = prefs.group && settings.groups.includes(prefs.group) ? prefs.group : null;
  return {
    ...camera,
    path: { ...camera.path, override: prefs.path ?? camera.path.override },
    displayName: localName ?? camera.name,
    localName,
    state: cameraState(camera, stream, missing),
    ...(!stream && missing && camera.path.preferred !== null && camera.online && camera.on ? { missingDetails: true as const } : {}),
    hidden: prefs.hidden === true,
    group,
    order: typeof prefs.order === "number" ? prefs.order : null,
  };
}

/** Wall order: ordered cameras first (lowest first), then by display name. */
export function byWallOrder(a: CameraView, b: CameraView): number {
  if (a.order !== null && b.order !== null && a.order !== b.order) return a.order - b.order;
  if (a.order !== null && b.order === null) return -1;
  if (a.order === null && b.order !== null) return 1;
  return a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id);
}

/** Stream status by camera. A stream server that fails leaves the states to the cameras. */
async function streamsById(ctx: CommandContext, cameras: readonly Camera[]): Promise<Map<string, StreamStatus>> {
  const list = await ctx.streams.status(undefined, cameras).catch(() => [] as StreamStatus[]);
  return new Map(list.map((s) => [s.camera, s]));
}

/** One camera `camera.import` read: ready when its brand gave a stream source for it. Never the source itself. */
export type ImportedCamera = {
  camera: CameraId;
  brand: BrandId;
  name: string;
  ready: boolean;
  /** "Ready, local", "Missing connection details" (a supported camera without a source yet) or "Not supported". */
  status: string;
};

/** `errors`: brands that failed while importing every brand; the others still report. */
export type ImportResult = { cameras: ImportedCamera[]; errors: { brand: BrandId; code: string; message: string }[]; message: string };

function importSummary(cameras: ImportedCamera[]): string {
  if (cameras.length === 0) return "No cameras found.";
  const ready = cameras.filter((c) => c.ready).length;
  const unsupported = cameras.length - ready;
  const parts = [`${ready} ready`, ...(unsupported ? [`${unsupported} not ready`] : [])];
  return `Imported ${cameras.length} camera${cameras.length === 1 ? "" : "s"}: ${parts.join(", ")}.`;
}

/** The camera a camera-scoped command resolved to. */
const target = async (ctx: CommandContext, ref: string): Promise<Camera> => ctx.camera ?? (await ctx.resolve(ref));

/** The name people know the camera by: the local name when set, else the brand's. */
async function nameOf(ctx: CommandContext, camera: Camera): Promise<string> {
  return (await ctx.settings.get()).cameras[camera.id]?.name ?? camera.name;
}

const unsupported = (camera: Camera) => new CommandError("not_supported", `${camera.name} does not support this.`);

/** Writes one setting through the camera's backend. */
async function setProperty(ctx: CommandContext, camera: Camera, prop: CameraProperty, value: unknown): Promise<void> {
  const backend = await ctx.backendFor(camera.id);
  if (!backend.setProperty) throw unsupported(camera);
  await backend.setProperty(camera.id, prop, value);
}

/** Sends one setting over the camera's stream session; a stream server without settings answers `not_supported`. */
async function sendSetting(ctx: CommandContext, camera: Camera, setting: CameraSetting): Promise<void> {
  if (!ctx.streams.setting) throw new CommandError("not_supported", `${camera.name} cannot change that here.`, { capability: setting.name });
  await ctx.streams.setting(camera.id, setting);
}

/** Writes a setting the backend may route over the camera's stream session (`onSession`), else through `setProperty`. */
async function writeSetting(ctx: CommandContext, camera: Camera, prop: CameraProperty, setting: CameraSetting): Promise<void> {
  const backend = await ctx.backendFor(camera.id);
  if (onSession(backend, setting.name)) return sendSetting(ctx, camera, setting);
  await setProperty(ctx, camera, prop, setting.value);
}

/** Runs one action through the camera's backend. */
async function runAction(ctx: CommandContext, camera: Camera, action: CameraAction): Promise<void> {
  const backend = await ctx.backendFor(camera.id);
  if (!backend.runAction) throw unsupported(camera);
  await backend.runAction(camera.id, action);
}

/** A camera name's length limit, as the demo and Wyze accept. */
const NAME_MAX = 64;

const onOff = (v: boolean) => (v ? "on" : "off");

type Toggle = {
  id: string;
  label: string;
  description: string;
  icon: string;
  /** Written through `setProperty`, or (`session`) over the stream session when the backend routes it there. */
  prop: CameraProperty | null;
  session?: "status_light" | "flip" | "logo";
  needs: Capability;
  /** The param name and the `Camera.settings` field. */
  param: "enabled" | "flipped" | "on";
  setting: string;
  paramHelp: string;
  /** "Motion detection on for Driveway." */
  message(value: boolean, name: string): string;
  /** confirmWhen: the needs_confirm message when this run turns it off. */
  offWarning?(name: string): string;
};

/** A setting that is on or off: a write through `setProperty`. */
function toggle(t: Toggle): AnyCommand {
  const verified = t.prop === "notifications" || t.prop === "motion_detection";
  const params: z.ZodObject = z.object({
    camera: cameraParam,
    [t.param]: z.boolean().describe(t.paramHelp),
    ...(verified ? { expected: z.boolean().optional().describe("Last confirmed value. Reject the edit if it has changed.") } : {}),
  });
  type P = Record<string, unknown>;
  const camOf = (ctx: CommandContext, p: P) => target(ctx, String(p.camera));
  const valueOf = (p: P) => p[t.param] === true;
  const offWarning = t.offWarning;
  return defineCommand({
    id: t.id,
    label: t.label,
    description: t.description,
    icon: t.icon,
    params,
    effect: "write",
    needs: t.needs,
    ...(verified ? { cameraSettings: true as const } : {}),
    invalidates: ["cameras"],
    ...(offWarning ? { confirmWhen: async (ctx: CommandContext, p: P) => (valueOf(p) ? null : offWarning(await nameOf(ctx, await camOf(ctx, p)))) } : {}),
    run: async (ctx, p: P): Promise<CameraChange> => {
      const camera = await camOf(ctx, p);
      const value = valueOf(p);
      if (t.prop === "notifications" || t.prop === "motion_detection") {
        await saveSwitch(ctx, camera, t.prop, value, p.expected as boolean | undefined);
      } else if (t.session && t.prop) await writeSetting(ctx, camera, t.prop, { name: t.session, value });
      else if (t.session) await sendSetting(ctx, camera, { name: t.session, value });
      else if (t.prop) await setProperty(ctx, camera, t.prop, value);
      const name = await nameOf(ctx, camera);
      return { camera: camera.id, name, setting: t.setting, value, message: t.message(value, name) };
    },
  });
}

export const commands: AnyCommand[] = [
  defineCommand({
    id: "camera.list",
    label: "List cameras",
    description:
      "Every camera from every signed-in brand, in wall order: brand, model, state, capabilities, stream path, and the local name, group and hidden flag from Settings. Pass group to list one group.",
    icon: "cctv",
    params: z.object({
      group: z.string().trim().min(1).optional().describe("Only cameras in this group (exact, case-insensitive)."),
    }),
    effect: "query",
    needs: null,
    topic: "cameras",
    poll: POLL.cameras,
    run: async (ctx, p): Promise<CameraView[]> => {
      let group: string | null = null;
      if (p.group !== undefined) {
        group = (await ctx.settings.get()).groups.find((g) => g.toLowerCase() === p.group?.toLowerCase()) ?? null;
        if (!group) throw new CommandError("bad_params", `No group named "${p.group}".`);
      }
      const cameras = await ctx.cameras();
      const streams = await streamsById(ctx, cameras);
      const missing = await withoutSource(ctx, cameras);
      // Read after listing: a brand may have moved saved prefs to new camera ids meanwhile.
      const settings = await ctx.settings.get();
      const views = cameras.map((c) => cameraView(c, settings, streams.get(c.id), missing.has(c.id)));
      return views.filter((v) => group === null || v.group === group).sort(byWallOrder);
    },
  }),

  defineCommand({
    id: "camera.get",
    label: "Camera details",
    description: "One camera: brand, model, firmware, IP address, Wi-Fi signal, settings, capabilities, state and the local choices from Settings.",
    icon: "cctv",
    params: z.object({ camera: cameraParam }),
    effect: "query",
    needs: null,
    topic: "cameras",
    poll: POLL.cameras,
    run: async (ctx, p): Promise<CameraView> => {
      const camera = ctx.camera ?? (await ctx.resolve(p.camera));
      const [settings, stream, missing] = await Promise.all([ctx.settings.get(), ctx.streams.status(camera.id, [camera]).catch(() => [] as StreamStatus[]), withoutSource(ctx, [camera])]);
      return cameraView(camera, settings, stream.find((s) => s.camera === camera.id), missing.has(camera.id));
    },
  }),

  defineCommand({
    id: "camera.import",
    label: "Re-import cameras",
    description:
      "Re-reads every camera and its stream connection details from the brand (or one brand) and stores them on this computer. Answers each camera as ready or not supported; never a key.",
    icon: "refresh-cw",
    params: z.object({
      brand: z.string().trim().min(1).optional().describe("Only this brand, as auth.status lists it. Default: every signed-in brand."),
    }),
    effect: "write",
    scope: "account",
    invalidates: ["cameras", "streams"],
    run: async (ctx, p): Promise<ImportResult> => {
      const backends = p.brand === undefined ? ctx.backends : [ctx.backend(p.brand)];
      const out: ImportedCamera[] = [];
      const errors: ImportResult["errors"] = [];
      for (const backend of backends) {
        try {
          const status = await backend.status();
          if (!status.signedIn) {
            if (p.brand !== undefined) throw new CommandError("not_signed_in", `Not signed in to ${backend.label}.`, { brand: backend.brand });
            continue;
          }
          const cameras = await backend.cameras();
          const ready = new Set((await backend.sources()).map((s) => s.camera));
          for (const c of cameras) {
            const ok = ready.has(c.id);
            const status = ok ? "Ready, local" : c.path.preferred !== null ? "Missing connection details" : "Not supported";
            out.push({ camera: c.id, brand: c.brand, name: c.name, ready: ok, status });
          }
        } catch (err) {
          // One brand asked for by name fails the command; across every brand, the others still report.
          if (p.brand !== undefined) throw err;
          const e = err as { code?: unknown; message?: unknown };
          errors.push({ brand: backend.brand, code: typeof e.code === "string" ? e.code : "brand_error", message: `${backend.label} cameras could not be read.` });
        }
      }
      out.sort((a, b) => a.name.localeCompare(b.name) || a.camera.localeCompare(b.camera));
      const message = importSummary(out) + errors.map((e) => ` ${e.message}`).join("");
      return { cameras: out, errors, message };
    },
  }),
  defineCommand({
    id: "camera.rename",
    label: "Rename camera",
    description:
      "Renames a camera in the brand's account, so the brand's own app shows the new name too. A local name from app.cameras.set still wins on this computer.",
    icon: "pencil",
    params: z.object({ camera: cameraParam, name: z.string().trim().min(1).max(NAME_MAX).describe(`The new name, 1 to ${NAME_MAX} characters.`) }),
    effect: "write",
    needs: "rename",
    // The name shows in event.list too.
    invalidates: ["cameras", "events"],
    run: async (ctx, p): Promise<CameraChange> => {
      const camera = await target(ctx, p.camera);
      const before = await nameOf(ctx, camera);
      await setProperty(ctx, camera, "name", p.name);
      const name = await nameOf(ctx, { ...camera, name: p.name });
      return { camera: camera.id, name, setting: "name", value: p.name, message: `Renamed ${before} to ${p.name}.` };
    },
  }),

  defineCommand({
    id: "camera.on",
    label: "Turn on camera",
    description: "Turns a camera back on after camera.off: it streams, records and detects motion again.",
    icon: "power",
    params: z.object({ camera: cameraParam }),
    effect: "write",
    needs: "power",
    invalidates: ["cameras", "streams"],
    run: async (ctx, p): Promise<CameraChange> => {
      const camera = await target(ctx, p.camera);
      await setProperty(ctx, camera, "power", true);
      const name = await nameOf(ctx, camera);
      return { camera: camera.id, name, setting: "on", value: true, message: `Turned on ${name}.` };
    },
  }),

  defineCommand({
    id: "camera.off",
    label: "Turn off camera",
    description: "Turns a camera off (privacy mode): it stops streaming, recording and detecting motion until camera.on. Needs confirm.",
    icon: "power-off",
    params: z.object({ camera: cameraParam }),
    effect: "disruptive",
    needs: "power",
    invalidates: ["cameras", "streams"],
    confirmMessage: async (ctx, p) =>
      `Turns off ${await nameOf(ctx, await target(ctx, p.camera))}. It stops streaming, recording and detecting motion until you turn it back on.`,
    run: async (ctx, p): Promise<CameraChange> => {
      const camera = await target(ctx, p.camera);
      await setProperty(ctx, camera, "power", false);
      const name = await nameOf(ctx, camera);
      return { camera: camera.id, name, setting: "on", value: false, message: `Turned off ${name}.` };
    },
  }),

  defineCommand({
    id: "camera.restart",
    label: "Restart camera",
    description: "Restarts a camera. It is offline for about a minute, then comes back on its own. Needs confirm.",
    icon: "rotate-ccw",
    params: z.object({ camera: cameraParam }),
    effect: "disruptive",
    needs: "restart",
    invalidates: ["cameras", "streams"],
    confirmMessage: async (ctx, p) =>
      `Restarts ${await nameOf(ctx, await target(ctx, p.camera))}. It stops streaming and recording for about a minute, then comes back on its own.`,
    run: async (ctx, p): Promise<CameraChange> => {
      const camera = await target(ctx, p.camera);
      await runAction(ctx, camera, { kind: "restart" });
      const name = await nameOf(ctx, camera);
      return { camera: camera.id, name, setting: "restart", value: null, message: `Restarting ${name}. It is back in about a minute.` };
    },
  }),

  toggle({
    id: "camera.motion_detection.set",
    label: "Set motion detection",
    description: "Turns motion detection on or off. Turning it off stops motion events and alerts, so it needs confirm.",
    icon: "activity",
    prop: "motion_detection",
    needs: "motion_detection",
    param: "enabled",
    setting: "motionDetection",
    paramHelp: "true to detect motion, false to stop.",
    message: (v, name) => `Motion detection ${onOff(v)} for ${name}.`,
    offWarning: (name) => `Turns off motion detection on ${name}. It stops recording motion events and alerting until you turn it back on.`,
  }),

  toggle({
    id: "camera.notifications.set",
    label: "Set notifications",
    description: "Turns the brand's push notifications for this camera on or off. Turning them off needs confirm.",
    icon: "bell",
    prop: "notifications",
    needs: "notifications",
    param: "enabled",
    setting: "notifications",
    paramHelp: "true to send notifications, false to stop.",
    message: (v, name) => `Notifications ${onOff(v)} for ${name}.`,
    offWarning: (name) => `Turns off notifications for ${name}. Nobody is alerted to its events until you turn them back on.`,
  }),

  defineCommand({
    id: "camera.night_vision.set",
    label: "Set night vision",
    description: "Sets night vision: auto (switches with the light), on or off.",
    icon: "moon",
    params: z.object({ camera: cameraParam, mode: z.enum(["auto", "on", "off"]).describe("auto, on or off.") }),
    effect: "write",
    needs: "night_vision",
    invalidates: ["cameras"],
    run: async (ctx, p): Promise<CameraChange> => {
      const camera = await target(ctx, p.camera);
      await writeSetting(ctx, camera, "night_vision", { name: "night_vision", value: p.mode });
      const name = await nameOf(ctx, camera);
      return { camera: camera.id, name, setting: "nightVision", value: p.mode, message: `Night vision ${p.mode} for ${name}.` };
    },
  }),

  toggle({
    id: "camera.status_light.set",
    label: "Set status light",
    description: "Turns the camera's status light on or off.",
    icon: "lightbulb",
    prop: "status_light",
    session: "status_light",
    needs: "status_light",
    param: "enabled",
    setting: "statusLight",
    paramHelp: "true for the light on.",
    message: (v, name) => `Status light ${onOff(v)} for ${name}.`,
  }),

  toggle({
    id: "camera.flip.set",
    label: "Flip picture",
    description: "Rotates the camera's picture 180 degrees, for a camera mounted upside down.",
    icon: "flip-vertical",
    prop: "flip",
    session: "flip",
    needs: "flip",
    param: "flipped",
    setting: "flipped",
    paramHelp: "true to rotate the picture 180 degrees.",
    message: (v, name) => `Picture ${v ? "flipped" : "upright"} for ${name}.`,
  }),

  toggle({
    id: "camera.logo.set",
    label: "Set logo",
    description: "Shows or hides the brand's logo on the camera's picture. Sent over the camera's stream session, so the camera must be streaming.",
    icon: "stamp",
    prop: null,
    session: "logo",
    needs: "logo",
    param: "enabled",
    setting: "logo",
    paramHelp: "true to show the logo.",
    message: (v, name) => `Logo ${v ? "shown" : "hidden"} for ${name}.`,
  }),

  toggle({
    id: "camera.spotlight.set",
    label: "Set spotlight",
    description: "Turns the camera's spotlight on or off.",
    icon: "flashlight",
    prop: "spotlight",
    needs: "spotlight",
    param: "on",
    setting: "spotlight",
    paramHelp: "true for the light on.",
    message: (v, name) => `Spotlight ${onOff(v)} for ${name}.`,
  }),

  toggle({
    id: "camera.floodlight.set",
    label: "Set floodlight",
    description: "Turns the camera's floodlight on or off.",
    icon: "lamp-ceiling",
    prop: "floodlight",
    needs: "floodlight",
    param: "on",
    setting: "floodlight",
    paramHelp: "true for the light on.",
    message: (v, name) => `Floodlight ${onOff(v)} for ${name}.`,
  }),

  defineCommand({
    id: "camera.siren.start",
    label: "Sound siren",
    description: "Sounds the camera's siren. It is loud and stops by itself after about 30 seconds, or with camera.siren.stop. Needs confirm.",
    icon: "siren",
    params: z.object({ camera: cameraParam }),
    effect: "disruptive",
    needs: "siren",
    invalidates: ["cameras"],
    confirmMessage: async (ctx, p) =>
      `Sounds the siren on ${await nameOf(ctx, await target(ctx, p.camera))}. It is loud and stops by itself after about 30 seconds.`,
    run: async (ctx, p): Promise<CameraChange> => {
      const camera = await target(ctx, p.camera);
      await runAction(ctx, camera, { kind: "siren", on: true });
      const name = await nameOf(ctx, camera);
      return { camera: camera.id, name, setting: "siren", value: true, message: `Siren sounding on ${name}.` };
    },
  }),

  defineCommand({
    id: "camera.siren.stop",
    label: "Stop siren",
    description: "Stops the camera's siren.",
    icon: "bell-off",
    params: z.object({ camera: cameraParam }),
    effect: "write",
    needs: "siren",
    invalidates: ["cameras"],
    run: async (ctx, p): Promise<CameraChange> => {
      const camera = await target(ctx, p.camera);
      await runAction(ctx, camera, { kind: "siren", on: false });
      const name = await nameOf(ctx, camera);
      return { camera: camera.id, name, setting: "siren", value: false, message: `Siren stopped on ${name}.` };
    },
  }),
];
