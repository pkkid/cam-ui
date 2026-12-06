/**
 * Wyze cloud thumbnails: the `thumbnail()` behind `camera.snapshot` when the
 * window is not playing the camera. `get_object_list` gives each camera's
 * latest picture as `device_params.camera_thumbnails` (`thumbnails_url`, a
 * signed short-lived https URL, and `thumbnails_ts`, epoch ms). Core reads
 * the list again (the URL expires, so it is never stored), fetches the bytes
 * and hands back the picture; the URL never leaves this file, not even in an
 * error. Nothing is written to disk. See docs/architecture/wyze-client.md.
 */

import type { Picture } from "../../backend";
import type * as M from "../../model";
import type { WyzeContext } from "./backend";
import { idKeyOf, OBJECT_LIST_PATH, toCamera, type WyzeDevice } from "./cameras";
import { brandError, networkError } from "./errors";

/** A thumbnail is a few hundred KB; refuse anything far larger. */
export const MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024;
export const THUMBNAIL_TIMEOUT_MS = 15_000;

type Thumbs = { thumbnails_url?: unknown; thumbnails_ts?: unknown };

/** Width and height from a PNG or JPEG header; null when it is neither. */
export function imageInfo(b: Uint8Array): { mimeType: string; width: number | null; height: number | null } | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { mimeType: "image/png", width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // Walk the segments to the first start-of-frame (SOF0 to SOF15, not DHT, JPG or DAC).
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) break;
      const marker = b[i + 1] as number;
      const len = view.getUint16(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { mimeType: "image/jpeg", width: view.getUint16(i + 7), height: view.getUint16(i + 5) };
      }
      i += 2 + len;
    }
    return { mimeType: "image/jpeg", width: null, height: null };
  }
  return null;
}

/** The camera's thumbnail URL and time from the list, or null when it has none. */
function thumbOf(device: WyzeDevice): { url: URL; takenAt: number } | null {
  const t = (device.device_params?.camera_thumbnails ?? null) as Thumbs | null;
  if (!t || typeof t.thumbnails_url !== "string" || typeof t.thumbnails_ts !== "number" || t.thumbnails_ts <= 0) return null;
  let url: URL;
  try {
    url = new URL(t.thumbnails_url);
  } catch {
    return null;
  }
  // Only ever a picture over https, never a local or plain-http address.
  if (url.protocol !== "https:") return null;
  return { url, takenAt: t.thumbnails_ts };
}

async function fetchBytes(ctx: WyzeContext, url: URL): Promise<Uint8Array> {
  const fetchFn = ctx.deps.fetch ?? ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), THUMBNAIL_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetchFn(url.href, { method: "GET", redirect: "error", signal: controller.signal });
    } catch {
      throw controller.signal.aborted ? networkError(THUMBNAIL_TIMEOUT_MS) : networkError();
    }
    if (!res.ok) throw brandError(`Wyze did not send the camera's thumbnail (HTTP ${res.status}).`);
    const size = Number(res.headers.get("content-length") ?? 0);
    if (size > MAX_THUMBNAIL_BYTES) throw brandError("Wyze sent a thumbnail that is too large.");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_THUMBNAIL_BYTES) throw brandError("Wyze sent a thumbnail that is too large.");
    return bytes;
  } finally {
    clearTimeout(timer);
  }
}

/** The camera's latest cloud thumbnail, or null when Wyze lists none for it. */
export async function wyzeThumbnail(ctx: WyzeContext, id: M.CameraId): Promise<Picture | null> {
  const client = await ctx.client();
  const data = await client.app<{ device_list?: unknown }>({ path: OBJECT_LIST_PATH, effect: "query" });
  const devices = Array.isArray(data?.device_list) ? (data.device_list as WyzeDevice[]) : [];
  const idKey = await idKeyOf(ctx);
  const device = devices.find((d) => toCamera(d, idKey)?.id === id);
  const thumb = device ? thumbOf(device) : null;
  if (!thumb) return null;
  const bytes = await fetchBytes(ctx, thumb.url);
  const info = imageInfo(bytes);
  if (!info) throw brandError("Wyze sent a thumbnail that is not a picture.");
  return { data: bytes, mimeType: info.mimeType, takenAt: thumb.takenAt, width: info.width, height: info.height };
}
