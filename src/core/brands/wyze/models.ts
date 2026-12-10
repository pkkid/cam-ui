/**
 * The Wyze models table: every camera model Cam UI knows, its name for
 * people, and the stream path it plays on. `tutk` models play over LAN TUTK
 * through streamd (go2rtc v1.10.0's `pkg/wyze`), and `webrtc` ones also over
 * Wyze's KVS signaling (kvs.ts); `null` models are listed but not supported
 * yet (KVS only, Gwell or battery cameras). Models not in the
 * table are not supported either. Each model's controls are in properties.ts.
 * See docs/architecture/stream-server.md#wyze-paths-per-camera.
 */

import type * as M from "../../model";
import { modelControls } from "./properties";

export type WyzeModel = {
  name: string;
  /** The path Cam UI plays it on, or null when no path is built for it yet. */
  path: "tutk" | null;
  /**
   * Also plays over Wyze's WebRTC (KVS) signaling (kvs.ts): offered as a pin
   * and as the engine's fallback after five failed TUTK tries. Only models
   * the path capture (2026-12-10) shows answering `get-streams`. None
   * prefers it yet: that needs the capture or a named public report showing
   * the model is KVS only.
   */
  webrtc?: true;
  /**
   * Pans and tilts over its stream session (streamd's K11000, K11018,
   * K11004). Only where a public client shows the model panning, with the
   * source next to it.
   */
  ptz?: true;
  /**
   * Lists events and their thumbnails and clips (`get_event_list`, events.ts).
   * Only models the capture (2026-12-06) shows an event list for.
   */
  events?: true;
};

/**
 * By `product_model`. Names and paths from public compatibility reports. The
 * capture (2026-12-05) saw `HL_CAM4` and `WYZE_CAKP2JFUS`, both typed
 * `Camera` with `p2p_id`, `enr`, `ip` and `dtls` in the list; the rest wait
 * for an account that has them.
 */
export const WYZE_MODELS: Readonly<Record<string, WyzeModel>> = {
  WYZEC1: { name: "Cam v1", path: null },
  "WYZEC1-JZ": { name: "Cam v2", path: "tutk" },
  // get_event_list answered for both in the capture (2026-12-06); get-streams for both in the path capture (2026-12-10).
  WYZE_CAKP2JFUS: { name: "Cam v3", path: "tutk", webrtc: true, events: true },
  HL_CAM3P: { name: "Cam v3 Pro", path: "tutk" },
  HL_CAM4: { name: "Cam v4", path: "tutk", webrtc: true, events: true },
  WYZECP1_JEF: { name: "Cam Pan", path: "tutk" },
  HL_PAN2: { name: "Cam Pan v2", path: "tutk" },
  // go2rtc PR #2761 (open; the K11000 move streamd sends) was checked at runtime on a "Wyze Pan V3".
  // Pan v1, v2 and Pro: no public client shows them panning (wyze-sdk and wyzeapy have no pan code), so not yet.
  HL_PAN3: { name: "Cam Pan v3", path: "tutk", ptz: true },
  HL_PANP: { name: "Cam Pan Pro", path: "tutk" },
  HL_WCO2: { name: "Cam Outdoor v2", path: "tutk" },
  HL_CFL2: { name: "Cam Floodlight v2", path: "tutk" },
  WYZEDB3: { name: "Video Doorbell", path: "tutk" },
  HL_DB2: { name: "Video Doorbell v2", path: "tutk" },
  // WebRTC (KVS) or Gwell only, or battery cameras: listed, not supported yet.
  GW_BE1: { name: "Video Doorbell Pro", path: null },
  GW_DBD: { name: "Video Doorbell Duo", path: null },
  GW_GC1: { name: "Cam OG", path: null },
  GW_GC2: { name: "Cam OG Telephoto", path: null },
  HL_PAN4: { name: "Cam Pan v4", path: null },
  WVOD1: { name: "Cam Outdoor", path: null },
  AN_RSCW: { name: "Battery Cam Pro", path: null },
  LD_CFP: { name: "Cam Floodlight Pro", path: null },
};

/** What every supported camera can do: what the stream server provides. Controls come from the property map. */
const STREAM_CAPABILITIES: readonly M.Capability[] = ["quality", "stream_path", "snapshot"];

/** The model's entry; an unknown model is named by its id and not supported. */
export function modelInfo(model: string): WyzeModel {
  return WYZE_MODELS[model] ?? { name: model, path: null };
}

/** True when Cam UI plays this model (a stream path exists for it). */
export function isSupportedModel(model: string): boolean {
  return modelInfo(model).path !== null;
}

/** A device is a camera when Wyze types it so, or its model is in the table (doorbells included). */
export function isCameraDevice(productType: unknown, model: unknown): boolean {
  return productType === "Camera" || (typeof model === "string" && model in WYZE_MODELS);
}

/**
 * Capabilities and paths for a model: the stream's, plus one per property
 * map entry (properties.ts), plus `ptz` and `events` and `event_clips` for models marked so. Unsupported models get only `snapshot`: the
 * cloud thumbnail needs no stream.
 */
export function modelCapabilities(model: string): { capabilities: M.Capability[]; path: M.Camera["path"] } {
  const info = modelInfo(model);
  if (!info.path) return { capabilities: ["snapshot"], path: { preferred: null, override: null, offered: [] } };
  const controls = Object.keys(modelControls(model)) as M.Capability[];
  const ptz: M.Capability[] = info.ptz ? ["ptz"] : [];
  const events: M.Capability[] = info.events ? ["events", "event_clips"] : [];
  const offered: M.StreamPath[] = info.webrtc ? [info.path, "webrtc"] : [info.path];
  return { capabilities: [...STREAM_CAPABILITIES, ...controls, ...ptz, ...events], path: { preferred: info.path, override: null, offered } };
}
