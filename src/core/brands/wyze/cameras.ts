/**
 * Wyze cameras: `get_object_list` mapped to Cam UI's `Camera` (cameras only),
 * and each camera's connection details (IP, p2p id, `enr`, MAC, model, DTLS)
 * kept in the brand's secrets section, never in settings and never in a
 * result. See docs/architecture/wyze-client.md#camera-list-and-keys.
 */

import { createHmac, randomBytes } from "node:crypto";

import type * as M from "../../model";
import { moveCameraPrefs } from "../../settings";
import type { SettingsStore } from "../../spec";
import type { WyzeContext } from "./backend";
import { doorbellGuidance } from "./camera-doorbell";
import { isCameraDevice, modelCapabilities, modelInfo } from "./models";

export const OBJECT_LIST_PATH = "/app/v2/home_page/get_object_list";
/** Public clients' P2P call. The capture (2026-12-05) got a gateway error from it; sources.ts falls back to DEVICE_INFO_PATH. */
export const IOTC_INFO_PATH = "/app/v2/device/get_iotc_info";
/** One device's details; the capture shows it carrying `p2p_id`, `enr`, `ip` and `dtls`. */
export const DEVICE_INFO_PATH = "/app/v2/device/get_device_Info";

/** One device as `get_object_list` lists it; only the fields Cam UI reads. */
export type WyzeDevice = {
  mac?: unknown;
  nickname?: unknown;
  product_model?: unknown;
  product_type?: unknown;
  firmware_ver?: unknown;
  conn_state?: unknown;
  p2p_id?: unknown;
  enr?: unknown;
  device_params?: {
    ip?: unknown;
    p2p_id?: unknown;
    dtls?: unknown;
    power_switch?: unknown;
    camera_thumbnails?: { thumbnails_ts?: unknown };
  } | null;
};

/**
 * Secret: what streamd needs to reach one camera. Kept under `cameras` in
 * the brand's secrets section, by camera id. Never returned by a command.
 */
export type WyzeConnection = {
  mac: string;
  model: string;
  ip: string | null;
  p2pId: string | null;
  enr: string | null;
  dtls: boolean;
  /** Epoch ms the p2p id and `enr` were last asked per camera (`get_iotc_info` or `get_device_Info`); the name is kept for stored data. */
  iotcAt?: number;
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** A MAC uppercase without separators. */
const normalMac = (mac: string): string => mac.replace(/[^0-9a-z]/gi, "").toUpperCase();

/**
 * The camera's id: "wyze:" and 10 hex characters of an HMAC-SHA256 of its
 * MAC under the install's id key. Stable while the key is kept, different
 * on another install, and the MAC cannot be read back from it (the key is
 * secret, so the small MAC space cannot be searched).
 * See docs/architecture/data-model.md#ids.
 */
export function cameraId(mac: string, idKey: string): M.CameraId {
  return `wyze:${createHmac("sha256", idKey).update(normalMac(mac)).digest("hex").slice(0, 10)}`;
}

/** The id M3 used, "wyze:<MAC>": only to move what was saved under it. */
export function legacyCameraId(mac: string): M.CameraId {
  return `wyze:${normalMac(mac)}`;
}

/** True for an id made by `cameraId`. */
export const isOpaqueId = (id: string): boolean => /^wyze:[0-9a-f]{10}$/.test(id);

/** First reads in flight per context, so two lists at once never make two keys. */
const making = new WeakMap<WyzeContext, Promise<string>>();

/** The install's id key from the stored section, made and saved the first time (single-flight). */
export async function idKeyOf(ctx: WyzeContext): Promise<string> {
  const stored = await ctx.load();
  let made = making.get(ctx);
  if (made) return made;
  if (stored.idKey) return stored.idKey;
  if (!made) {
    const idKey = randomBytes(32).toString("hex");
    made = ctx.save({ idKey }).then(() => idKey);
    making.set(ctx, made);
    made.then(
      () => making.delete(ctx),
      () => making.delete(ctx),
    );
  }
  return made;
}

// See docs/wyze-api/settings-cloud.md. The companion app checks firmware
// and service eligibility. An app instruction never enables an operation.
function guidance(model: string): M.Camera["guidance"] {
  if (!modelInfo(model).path) return;
  const topics: M.CameraGuidance[] = ["firmware_updates", "sharing"];
  if (model === "HL_CAM4") topics.push("access_history");
  topics.push("reset_services");
  // Legacy RTSP models and Pan v3 (Wyze firmware notes, 2026-02-02).
  if (["WYZEC1-JZ", "WYZE_CAKP2JFUS", "WYZECP1_JEF", "HL_PAN3"].includes(model)) topics.push("rtsp");
  // Mobile instructions only. See docs/wyze-api/clock-and-decoder.md.
  if (model === "WYZE_CAKP2JFUS" || model === "HL_CAM4") topics.push("sync_time");
  return { app: "Wyze app", topics, doorbell: doorbellGuidance(model) };
}

/** One listed device to a Camera, or null when it is not a camera. */
export function toCamera(d: WyzeDevice, idKey: string): M.Camera | null {
  const mac = str(d.mac);
  const model = str(d.product_model);
  if (!mac || !model || !isCameraDevice(d.product_type, model)) return null;
  const params = d.device_params ?? {};
  const thumbTs = params.camera_thumbnails?.thumbnails_ts;
  const { capabilities, path } = modelCapabilities(model);
  return {
    id: cameraId(mac, idKey),
    brand: "wyze",
    name: str(d.nickname) ?? modelInfo(model).name,
    model,
    modelName: modelInfo(model).name,
    firmware: str(d.firmware_ver),
    online: d.conn_state === 1 || d.conn_state === "1",
    // power_switch 2 is privacy mode (off); missing means on.
    on: !(params.power_switch === 2 || params.power_switch === "2"),
    lanIp: str(params.ip),
    signalDbm: null,
    capabilities,
    guidance: guidance(model),
    settings: { motionDetection: null, notifications: null, nightVision: null, statusLight: null, flipped: null },
    path,
    thumbnailAt: typeof thumbTs === "number" && thumbTs > 0 ? new Date(thumbTs).toISOString() : null,
  };
}

/** A camera's connection details from the list. The capture has `enr` at the top and `p2p_id`, `ip`, `dtls` in `device_params`; a top-level `p2p_id` is still read. */
export function connectionFrom(d: WyzeDevice): WyzeConnection {
  const params = d.device_params ?? {};
  return {
    mac: str(d.mac) ?? "",
    model: str(d.product_model) ?? "",
    ip: str(params.ip),
    p2pId: str(d.p2p_id) ?? str(params.p2p_id),
    enr: str(d.enr),
    dtls: params.dtls === 1 || params.dtls === "1",
  };
}

/** The stored connection details, by camera id. */
export async function storedConnections(ctx: WyzeContext): Promise<Record<M.CameraId, WyzeConnection>> {
  return ((await ctx.load()).cameras ?? {}) as Record<M.CameraId, WyzeConnection>;
}

/**
 * Reads the device list, stores every camera's connection details (keeping
 * the p2p id and `enr` an earlier per-camera read found when the list lacks
 * them, and dropping cameras no longer listed), and answers the cameras.
 * Settings saved under an M3 id ("wyze:<MAC>") move to the camera's id here,
 * once.
 */
export async function listCameras(ctx: WyzeContext): Promise<M.Camera[]> {
  const client = await ctx.client();
  const data = await client.app<{ device_list?: unknown }>({ path: OBJECT_LIST_PATH, effect: "query" });
  const devices = Array.isArray(data?.device_list) ? (data.device_list as WyzeDevice[]) : [];
  const idKey = await idKeyOf(ctx);
  const before = await storedConnections(ctx);
  const cameras: M.Camera[] = [];
  const connections: Record<M.CameraId, WyzeConnection> = {};
  const moves: Record<M.CameraId, M.CameraId> = {};
  for (const d of devices) {
    const camera = toCamera(d, idKey);
    if (!camera) continue;
    cameras.push(camera);
    const listed = connectionFrom(d);
    const legacy = legacyCameraId(listed.mac);
    moves[legacy] = camera.id;
    const old = before[camera.id] ?? before[legacy];
    if ((!listed.p2pId || !listed.enr) && old?.iotcAt !== undefined && old.mac === listed.mac) {
      connections[camera.id] = { ...listed, p2pId: listed.p2pId ?? old.p2pId, enr: listed.enr ?? old.enr, ip: listed.ip ?? old.ip, iotcAt: old.iotcAt };
    } else {
      connections[camera.id] = listed;
    }
  }
  await ctx.save({ cameras: connections });
  if (ctx.deps.settings) await movePrefs(ctx, ctx.deps.settings, idKey, moves);
  return cameras;
}

/**
 * Moves prefs saved under M3 ids, only when the id key is safely kept: in a
 * real keychain and read back from it. Otherwise the next start makes a new
 * key, and prefs moved to this one's ids would be lost; they stay under the
 * old ids instead.
 */
async function movePrefs(ctx: WyzeContext, settings: SettingsStore, idKey: string, moves: Record<M.CameraId, M.CameraId>): Promise<void> {
  const saved = (await settings.get()).cameras;
  if (!Object.keys(moves).some((id) => id in saved)) return;
  if ((await ctx.deps.secrets.storage()) !== "keychain") return;
  if ((await ctx.deps.secrets.load())?.idKey !== idKey) return;
  await moveCameraPrefs(settings, moves);
}
