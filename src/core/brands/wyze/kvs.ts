/**
 * Wyze's WebRTC (KVS) stream info: `get-streams` on the app-core host,
 * mapped to the brand-neutral `kvs:` source streamd plays
 * (docs/architecture/stream-server.md#kvs-source).
 *
 * The request is the one the path capture (2026-12-10,
 * test/fixtures/wyze/paths/) sent and Wyze answered with code "1" for
 * `HL_CAM4` and `WYZE_CAKP2JFUS`: signed with M5's Android scheme
 * (signing.ts), body `device_list: [{ device_id: <MAC>, device_model,
 * provider: "webrtc", parameters: { use_trickle: true } }]`. The answer's
 * `data[]` holds per device its `property` (`iot-device::iot-state` online,
 * `iot-device::iot-power` on) and `params`: `signaling_url` (a pre-signed
 * `wss://` URL to `kinesisvideo.<region>.amazonaws.com`), `auth_token` (not
 * used) and `ice_servers[]` of `{ url, username, credential }`.
 *
 * Mapping (decided in M6.5, docs/wyze-api/endpoints.md#streaming):
 * - `clientId` is the URL's own `X-Amz-ClientId`, the viewer id Wyze
 *   signed into the URL; the worker's signaling client sends it as the viewer's
 *   `recipientClientId`. A URL without one is refused.
 * - `expires`: the answer has no expiry field, so it is the URL's
 *   `X-Amz-Date` plus `X-Amz-Expires` (1800 s in the capture), less
 *   `EXPIRY_MARGIN_MS`. The ICE credentials carry no expiry Cam UI can
 *   read; they are asked for together with the URL, so they share it.
 * - `ice`: each server as `{ urls: [url] }` plus its username and
 *   credential when not empty (the capture's STUN entries had empty ones).
 *
 * Everything in the answer but the IoT state is secret: it never reaches a
 * log, an error or a result; only the stream server client sees the source.
 */

import { BackendError } from "../../errors";
import type * as M from "../../model";
import type { WyzeConnection } from "./cameras";
import type { WyzeClient } from "./client";
import { brandError, BRAND } from "./errors";

/** On the app-core host, signed. */
export const GET_STREAMS_PATH = "/app/v4/camera/get-streams";

/** A source is handed out as expiring this long before the URL itself stops working. */
export const EXPIRY_MARGIN_MS = 60_000;

/** An answer must last longer than this to be handed out: the engine refreshes a source this close to its expiry before a dial (session.ts NEAR_EXPIRY_MS). */
export const MIN_FRESH_MS = 60_000;

/** streamd takes at most this many ICE servers per source. */
export const MAX_ICE = 8;

const STATE_KEY = "iot-device::iot-state";
const POWER_KEY = "iot-device::iot-power";

export const KVS_MESSAGES = {
  offline: "Wyze reports this camera offline.",
  off: "This camera is turned off.",
  missing: "Wyze did not send WebRTC stream details for this camera.",
  unusable: "Wyze sent WebRTC stream details Cam UI cannot use.",
  expired: "Wyze's WebRTC stream link had already expired. Check this computer's clock.",
} as const;

/** The `kvs:` source's JSON, as streamd reads it. */
export type KvsSource = {
  url: string;
  clientId: string;
  ice: { urls: string[]; username?: string; credential?: string }[];
  expires: string;
};

/** The request body (the signer adds the nonce). */
export function getStreamsBody(c: Pick<WyzeConnection, "mac" | "model">): Record<string, unknown> {
  return { device_list: [{ device_id: c.mac, device_model: c.model, provider: "webrtc", parameters: { use_trickle: true } }] };
}

/** True for a loopback IP literal (never a name such as `localhost`), as streamd's dev flag allows. */
function isLoopbackLiteral(hostname: string): boolean {
  return hostname === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
}

/**
 * Whether streamd would take this signaling URL: `wss://` to an AWS Kinesis
 * Video host, no user info or fragment; with `allowLoopback` (a fake Wyze
 * only) also `ws://` or `wss://` to a loopback IP literal.
 */
export function signalingUrlOk(url: URL, allowLoopback: boolean): boolean {
  if (url.username || url.password || url.hash) return false;
  const host = url.hostname.toLowerCase();
  // The same pattern as streamd's kvsHost (streamd/kvs.go), so the engine refuses what streamd would.
  if (url.protocol === "wss:" && /^([a-z0-9-]+\.)*kinesisvideo\.[a-z0-9-]+\.amazonaws\.com$/.test(host)) return true;
  return allowLoopback && (url.protocol === "ws:" || url.protocol === "wss:") && isLoopbackLiteral(host);
}

/** `X-Amz-Date` (`20261210T183000Z`) as epoch ms, or null. */
export function amzDate(text: string | null): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(text ?? "");
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number) as [number, number, number, number, number, number, number];
  const at = Date.UTC(y, mo - 1, d, h, mi, s);
  return Number.isFinite(at) ? at : null;
}

/** When the signed URL stops working (epoch ms), from its own query, or null when it does not say. */
export function urlExpiry(url: URL): number | null {
  const at = amzDate(url.searchParams.get("X-Amz-Date"));
  const ttl = url.searchParams.get("X-Amz-Expires");
  if (at === null || !ttl || !/^\d{1,6}$/.test(ttl)) return null;
  return at + Number(ttl) * 1000;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/** A MAC or device id compared by its hex digits only. */
const hex = (v: string): string => v.replace(/[^0-9a-f]/gi, "").toUpperCase();

/** Each ICE server streamd takes (`stun:`, `turn:`, `turns:`), at most `MAX_ICE`. */
function iceServers(list: unknown): KvsSource["ice"] {
  const out: KvsSource["ice"] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const s = obj(raw);
    const url = text(s?.url ?? (Array.isArray(s?.urls) ? s.urls[0] : s?.urls));
    if (!/^(stun|turns?):\S+$/i.test(url)) continue;
    const username = text(s?.username);
    const credential = text(s?.credential);
    out.push({ urls: [url], ...(username ? { username } : {}), ...(credential ? { credential } : {}) });
    if (out.length === MAX_ICE) break;
  }
  return out;
}

/**
 * Maps one `get-streams` answer for camera `mac` to a `kvs:` source.
 * Throws `camera_offline` when Wyze reports it offline or off, and
 * `brand_error` when the answer lacks the camera or a usable URL. Expiry is
 * checked by the caller (it may ask again).
 */
export function kvsFromAnswer(data: unknown, mac: string, allowLoopback: boolean): KvsSource & { expiresAt: number } {
  const list = Array.isArray(data) ? data : [];
  const want = hex(mac);
  const entry = want ? list.map(obj).find((d) => d && hex(text(d.device_id)) === want) : undefined;
  if (!entry) throw brandError(KVS_MESSAGES.missing);
  const prop = obj(entry.property) ?? {};
  // Only an explicit 0 counts: the capture saw 1 for both, and a missing key says nothing.
  if (prop[STATE_KEY] !== undefined && Number(prop[STATE_KEY]) === 0) throw new BackendError("camera_offline", KVS_MESSAGES.offline, { brand: BRAND });
  if (prop[POWER_KEY] !== undefined && Number(prop[POWER_KEY]) === 0) throw new BackendError("camera_offline", KVS_MESSAGES.off, { brand: BRAND });
  const params = obj(entry.params);
  const raw = text(params?.signaling_url);
  if (!raw) throw brandError(KVS_MESSAGES.missing);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw brandError(KVS_MESSAGES.unusable);
  }
  const clientId = url.searchParams.get("X-Amz-ClientId") ?? "";
  const until = urlExpiry(url);
  if (!signalingUrlOk(url, allowLoopback) || !/^[!-~]{1,256}$/.test(clientId) || until === null) throw brandError(KVS_MESSAGES.unusable);
  const expiresAt = until - EXPIRY_MARGIN_MS;
  return { url: raw, clientId, ice: iceServers(params?.ice_servers), expires: new Date(expiresAt).toISOString(), expiresAt };
}

/** The `kvs:` source URL streamd takes. */
export function kvsSourceUrl(k: KvsSource): string {
  return `kvs:${JSON.stringify({ url: k.url, clientId: k.clientId, ice: k.ice, expires: k.expires })}`;
}

/**
 * One fresh `kvs:` source for one camera: `get-streams` as a query (inside
 * the client's limiter; retried only as queries are). An answer already
 * past its expiry on arrival is asked for once more; a second one is a
 * `brand_error` (the computer's clock is likely off).
 */
export async function fetchKvsSource(client: WyzeClient, camera: M.CameraId, c: WyzeConnection, clock: () => number, allowLoopback: boolean): Promise<M.StreamSource> {
  for (let attempt = 0; ; attempt++) {
    const data = await client.app<unknown>({ host: "appCore", path: GET_STREAMS_PATH, body: getStreamsBody(c), effect: "query" });
    const k = kvsFromAnswer(data, c.mac, allowLoopback);
    if (k.expiresAt - clock() > MIN_FRESH_MS) return { camera, url: kvsSourceUrl(k), path: "webrtc" };
    if (attempt >= 1) throw brandError(KVS_MESSAGES.expired);
  }
}
