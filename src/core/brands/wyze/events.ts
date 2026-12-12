/**
 * Wyze events: `events()` and `eventMedia()` behind `event.list`,
 * `event.get`, `event.clip.save` and the window's `cam-media://`.
 *
 * Both read `POST /app/v4/device/get_event_list` on the app-core host,
 * signed (client.ts and signing.ts), which the capture of 2026-12-06
 * answered with `code` "1" (test/fixtures/wyze/get_event_list.*.json).
 * Cameras go in batches, each request through the client's shared limiter;
 * pages follow `next_page`, newest first.
 *
 * `event()` and `eventMedia()` look up an event near its timestamp.
 * Simultaneous requests share one window across the requested cameras.
 *
 * Media URLs in `file_list` are signed and short-lived. They are never
 * stored, logged or returned: `eventMedia` reads the event again on every
 * call, takes the URL, fetches it (https only, a size cap, no redirects)
 * and hands back the bytes. No URL reaches a result or an error. Core's
 * media cache keeps the bytes, so a clip costs one lookup and one fetch.
 * See docs/architecture/wyze-client.md#events.
 */

import type { EventMedia } from "../../backend";
import type * as M from "../../model";
import type { WyzeContext } from "./backend";
import { listCameras, storedConnections, type WyzeConnection } from "./cameras";
import { brandError, networkError } from "./errors";
import { BackendError } from "../../errors";
import { imageInfo } from "./thumbnails";

export const EVENT_LIST_PATH = "/app/v4/device/get_event_list";

/** Cameras per request. Public clients send several MACs in one list; the capture sent one. */
export const EVENT_BATCH = 10;
/** Events per request. The capture asked for 10; Wyze's own maximum is not known. */
export const EVENT_PAGE = 20;
/** Events `events()` answers when the query gives no limit: `event.list`'s maximum. */
export const DEFAULT_LIMIT = 1000;
/** How far back `events()` reads when the query gives no `since`: Wyze keeps 14 days of free event clips. */
export const DEFAULT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/** A thumbnail is a few hundred KB, a clip a few MB; refuse anything far larger. */
export const MAX_MEDIA_BYTES: Record<M.EventMediaKind, number> = { thumbnail: 8 * 1024 * 1024, clip: 64 * 1024 * 1024 };
export const MEDIA_TIMEOUT_MS = 30_000;

/**
 * `tag_list` codes the capture showed (101 on a `WYZE_CAKP2JFUS`, 102 on a
 * `WYZE_CAKP2JFUS`, 103 on an `HL_CAM4`), named as wyze-sdk's `AiEventType`
 * (Unlicense) names them. Only captured codes: any other tag is not mapped.
 */
export const TAG_TYPES: Readonly<Record<number, M.EventType>> = { 101: "person", 102: "vehicle", 103: "pet" };

/**
 * `event_value` codes the capture showed ("13" on every event), named as
 * wyze-sdk's `EventAlarmType` names them (13 is one of its motion codes).
 * Only captured codes: any other value maps to "other".
 */
export const VALUE_TYPES: Readonly<Record<string, M.EventType>> = { "13": "motion" };

/** `file_list` kinds: 1 the thumbnail (jpg in the capture), 2 and 3 clips (mp4 in the capture). */
const THUMBNAIL_TYPE = 1;
const CLIP_TYPES = [2, 3] as const;

/** One event as get_event_list answers it (fields Cam UI reads). */
export type WyzeEvent = {
  event_id?: unknown;
  device_id?: unknown;
  device_model?: unknown;
  event_value?: unknown;
  event_ts?: unknown;
  thumbnail_only?: unknown;
  file_list?: unknown;
  event_resources?: unknown;
  tag_list?: unknown;
};

type EventPage = { event_list?: unknown; next_page?: unknown };
type WyzeFile = { type?: unknown; url?: unknown };

/** The event's type: a known AI tag first, then its value, else "other". Never a guess from an unseen code. */
export function eventType(e: WyzeEvent): M.EventType {
  const tags = Array.isArray(e.tag_list) ? e.tag_list : [];
  for (const tag of tags) {
    const code = Number(tag);
    if (Object.hasOwn(TAG_TYPES, code)) return TAG_TYPES[code] as M.EventType;
  }
  const value = String(e.event_value ?? "");
  return Object.hasOwn(VALUE_TYPES, value) ? (VALUE_TYPES[value] as M.EventType) : "other";
}

function files(e: WyzeEvent): WyzeFile[] {
  return Array.isArray(e.file_list) ? (e.file_list.filter((f) => f && typeof f === "object") as WyzeFile[]) : [];
}

/** True when the event lists a clip (`file_list` type 2 or 3). */
export function eventHasClip(e: WyzeEvent): boolean {
  return files(e).some((f) => (CLIP_TYPES as readonly unknown[]).includes(f.type) && typeof f.url === "string");
}

/** Seconds from `event_resources` begin to end; null when missing or implausible. Epoch ms or s, as the capture kept only their type. */
export function eventDuration(e: WyzeEvent): number | null {
  const r = e.event_resources as { begin_time?: unknown; end_time?: unknown } | null | undefined;
  if (!r || typeof r.begin_time !== "number" || typeof r.end_time !== "number") return null;
  const ms = r.begin_time > 1e12 ? 1 : 1000;
  const sec = Math.round(((r.end_time - r.begin_time) * ms) / 1000);
  return sec > 0 && sec <= 3600 ? sec : null;
}

/**
 * Cam UI's event id: the camera's id, the event's time and Wyze's id, so
 * `eventMedia` can ask for exactly that event again. Wyze's event id is
 * not a secret; the MAC never appears (the camera id is opaque).
 */
export function eventId(camera: M.CameraId, ts: number, wyzeId: string): M.EventId {
  return `${camera}~${ts}~${wyzeId}`;
}

function parseEventId(id: string): { camera: M.CameraId; ts: number; wyzeId: string } | null {
  const m = /^(wyze:[0-9a-f]{10})~(\d{1,15})~([A-Za-z0-9_-]{1,128})$/.exec(id);
  return m ? { camera: m[1] as string, ts: Number(m[2]), wyzeId: m[3] as string } : null;
}

/** One listed event to a CameraEvent, or null when it lacks an id or time. */
export function toEvent(e: WyzeEvent, camera: M.CameraId): M.CameraEvent | null {
  if (typeof e.event_id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(e.event_id)) return null;
  if (typeof e.event_ts !== "number" || !Number.isFinite(e.event_ts) || e.event_ts <= 0) return null;
  return {
    id: eventId(camera, e.event_ts, e.event_id),
    camera,
    at: new Date(e.event_ts).toISOString(),
    type: eventType(e),
    durationSec: eventDuration(e),
    hasClip: eventHasClip(e),
  };
}

const normalMac = (mac: string) => mac.replace(/[^0-9a-z]/gi, "").toUpperCase();

/** Connection details per camera id; reads the device list when a camera is not stored yet. */
async function connections(ctx: WyzeContext, ids: readonly M.CameraId[]): Promise<Record<M.CameraId, WyzeConnection>> {
  let stored = await storedConnections(ctx);
  if (ids.some((id) => !stored[id])) {
    await listCameras(ctx);
    stored = await storedConnections(ctx);
  }
  return stored;
}

/** One get_event_list request for these MACs, between two epoch ms times, newest first. */
async function page(ctx: WyzeContext, macs: string[], begin: number, end: number, count: number): Promise<{ list: WyzeEvent[]; more: boolean }> {
  const client = await ctx.client();
  const data = await client.app<EventPage>({
    host: "appCore",
    path: EVENT_LIST_PATH,
    // As the capture sent it: the MACs as both lists, sorted keys (the client sorts), no value or tag filter.
    body: { device_id_list: macs, device_mac_list: macs, event_type: "", begin_time: begin, end_time: end, count, order_by: 2, event_value_list: [], event_tag_list: [] },
    effect: "query",
  });
  const list = Array.isArray(data?.event_list) ? (data.event_list.filter((e) => e && typeof e === "object") as WyzeEvent[]) : [];
  return { list, more: data?.next_page === true };
}

/** `events()`: the query's cameras in batches, each paged newest first until the limit or the window's end. */
export async function listEvents(ctx: WyzeContext, query: M.EventQuery): Promise<M.CameraEvent[]> {
  const ids = query.cameras ?? [];
  if (ids.length === 0) return [];
  const limit = query.limit ?? DEFAULT_LIMIT;
  const now = ctx.clock();
  const begin = query.since ? Date.parse(query.since) : now - DEFAULT_WINDOW_MS;
  // Nothing has happened after now; never send Wyze an inverted range.
  const until = query.before ? Math.min(now, Date.parse(query.before) - 1) : now;
  if (!(begin <= until)) return [];
  const types = query.types ? new Set(query.types) : null;
  const stored = await connections(ctx, ids);
  const byMac = new Map<string, M.CameraId>();
  for (const id of ids) {
    const c = stored[id];
    if (c?.mac) byMac.set(normalMac(c.mac), id);
  }
  const macs = [...byMac.keys()];
  const out: M.CameraEvent[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < macs.length; i += EVENT_BATCH) {
    const batch = macs.slice(i, i + EVENT_BATCH);
    let end = until;
    let kept = 0;
    for (;;) {
      const { list, more } = await page(ctx, batch, begin, end, EVENT_PAGE);
      let oldest = Number.POSITIVE_INFINITY;
      for (const raw of list) {
        if (typeof raw.event_ts === "number") oldest = Math.min(oldest, raw.event_ts);
        const mac = typeof raw.device_id === "string" ? normalMac(raw.device_id) : "";
        const camera = byMac.get(mac);
        if (!camera) continue;
        const ev = toEvent(raw, camera);
        if (!ev || Number(raw.event_ts) > end || Number(raw.event_ts) < begin || seen.has(ev.id) || (types && !types.has(ev.type))) continue;
        seen.add(ev.id);
        out.push(ev);
        kept++;
      }
      // Next page: everything older than the oldest event on this one.
      if (!more || list.length === 0 || kept >= limit || !Number.isFinite(oldest) || oldest > end || oldest - 1 < begin) break;
      end = oldest - 1;
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id)).slice(0, limit);
}

/** The one origin a fake's plain-http media may use: the configured app-core host, when it is a loopback fake. */
function fakeMediaOrigin(ctx: WyzeContext): string | null {
  const origin = ctx.deps.hosts?.appCore ?? ctx.deps.fakeOrigin ?? null;
  if (!origin) return null;
  const url = new URL(origin);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  return url.protocol === "http:" && loopback ? url.origin : null;
}

const refused = (kind: M.EventMediaKind) => brandError(`Wyze refused the event's ${kind} link. It may have expired; try again.`);

async function fetchMedia(ctx: WyzeContext, url: URL, kind: M.EventMediaKind): Promise<Uint8Array> {
  const fetchFn = ctx.deps.fetch ?? ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
  const cap = MAX_MEDIA_BYTES[kind];
  const tooLarge = () => brandError(`Wyze sent an event ${kind} that is too large.`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MEDIA_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetchFn(url.href, { method: "GET", redirect: "error", signal: controller.signal });
    } catch {
      throw controller.signal.aborted ? networkError(MEDIA_TIMEOUT_MS) : networkError();
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw refused(kind);
    }
    if (Number(res.headers.get("content-length") ?? 0) > cap) {
      await res.body?.cancel().catch(() => {});
      throw tooLarge();
    }
    // Read in chunks so a body without a length still stops at the cap.
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body?.getReader();
    if (reader) {
      for (;;) {
        let r: ReadableStreamReadResult<Uint8Array>;
        try {
          r = await reader.read();
        } catch {
          throw controller.signal.aborted ? networkError(MEDIA_TIMEOUT_MS) : networkError();
        }
        if (r.done) break;
        size += r.value.byteLength;
        if (size > cap) {
          await reader.cancel().catch(() => {});
          throw tooLarge();
        }
        chunks.push(r.value);
      }
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.byteLength;
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

/** True when the bytes start with an MP4 `ftyp` box. */
function isMp4(b: Uint8Array): boolean {
  return b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70;
}

/** How far either side of an id's time a lookup asks, in case Wyze's range is exclusive. */
export const LOOKUP_WINDOW_MS = 1000;

// Group simultaneous visible rows into a single list request. Never cache
// signed links. A sparse selection can span more than one page, so look up
// a missing row individually when the batch was truncated.
type PendingRow = { mac: string; ts: number; wyzeId: string; resolve: (row: WyzeEvent | null) => void; reject: (error: unknown) => void };
const pending = new WeakMap<WyzeContext, PendingRow[]>();

function batchRow(ctx: WyzeContext, mac: string, ts: number, wyzeId: string): Promise<WyzeEvent | null> {
  return new Promise((resolve, reject) => {
    let rows = pending.get(ctx);
    if (!rows) {
      const batch: PendingRow[] = [];
      rows = batch;
      pending.set(ctx, batch);
      setTimeout(() => {
        pending.delete(ctx);
        for (let i = 0; i < batch.length; i += EVENT_BATCH) void readRows(ctx, batch.slice(i, i + EVENT_BATCH));
      }, 20);
    }
    rows.push({ mac, ts, wyzeId, resolve, reject });
  });
}

async function readRows(ctx: WyzeContext, rows: PendingRow[]): Promise<void> {
  try {
    const times = rows.map((r) => r.ts);
    const macs = [...new Set(rows.map((r) => r.mac))];
    const { list, more } = await page(ctx, macs, Math.min(...times) - LOOKUP_WINDOW_MS, Math.max(...times) + LOOKUP_WINDOW_MS, EVENT_PAGE);
    for (const row of rows) {
      const hit = list.find((e) => e.event_id === row.wyzeId && e.event_ts === row.ts && typeof e.device_id === "string" && normalMac(e.device_id) === row.mac);
      if (!hit && rows.length > 1 && (more || list.length >= EVENT_PAGE)) void readRows(ctx, [row]);
      else row.resolve(hit ?? null);
    }
  } catch (err) {
    for (const row of rows) row.reject(err);
  }
}

/**
 * Lookups running now, by event id: callers that ask for the same event
 * while one runs (a thumbnail and its clip) share it. An entry holds the
 * listed event, signed URLs included, only until its request answers; it is
 * dropped then, so no URL outlives the fetch that reads it.
 */
const lookups = new WeakMap<WyzeContext, Map<M.EventId, Promise<{ raw: WyzeEvent; camera: M.CameraId } | null>>>();

/**
 * One event by Cam UI's id. Batched lookups still require an exact
 * camera, event id and timestamp match. Null when the id is not a
 * Wyze event id or Wyze no longer has the event.
 */
function lookup(ctx: WyzeContext, id: M.EventId): Promise<{ raw: WyzeEvent; camera: M.CameraId } | null> {
  let running = lookups.get(ctx);
  if (!running) lookups.set(ctx, (running = new Map()));
  const shared = running.get(id);
  if (shared) return shared;
  const p = (async () => {
    const parsed = parseEventId(id);
    if (!parsed) return null;
    const conn = (await connections(ctx, [parsed.camera]))[parsed.camera];
    if (!conn?.mac) return null;
    const mac = normalMac(conn.mac);
    const raw = await batchRow(ctx, mac, parsed.ts, parsed.wyzeId);
    return raw ? { raw, camera: parsed.camera } : null;
  })();
  running.set(id, p);
  const done = () => {
    if (running.get(id) === p) running.delete(id);
  };
  p.then(done, done);
  return p;
}

/** `event()`: one event by id from a narrow lookup (see `lookup`), never a search of every camera's list. */
export async function wyzeEvent(ctx: WyzeContext, id: M.EventId): Promise<M.CameraEvent | null> {
  const found = await lookup(ctx, id);
  return found ? toEvent(found.raw, found.camera) : null;
}

/**
 * `eventMedia()`: reads the event again (its URLs expire, so none is kept),
 * fetches its thumbnail or first clip and checks the bytes are a picture or
 * an MP4. `bad_params` when the event is gone or has no such media;
 * `brand_error` when the link is refused or expired, or not https. No URL
 * in any message. Core's media cache (src/core/media.ts) keeps the bytes,
 * so a clip's range requests call this once.
 */
export async function wyzeEventMedia(ctx: WyzeContext, id: M.EventId, kind: M.EventMediaKind): Promise<EventMedia> {
  const found = await lookup(ctx, id);
  if (!found) throw new BackendError("bad_params", "Wyze no longer has that event.");
  const event = found.raw;
  const all = files(event);
  const file = kind === "thumbnail" ? all.find((f) => f.type === THUMBNAIL_TYPE) : CLIP_TYPES.map((t) => all.find((f) => f.type === t)).find(Boolean);
  if (!file || typeof file.url !== "string") throw new BackendError("bad_params", kind === "clip" ? "That event has no clip." : "That event has no thumbnail.");
  let url: URL;
  try {
    url = new URL(file.url);
  } catch {
    throw brandError(`Wyze sent an event ${kind} link Cam UI cannot read.`);
  }
  // Only ever https; plain http only from a loopback fake configured as the app-core host.
  const fake = fakeMediaOrigin(ctx);
  if (url.protocol !== "https:" && !(fake && url.origin === fake)) throw brandError(`Wyze sent an event ${kind} link that is not https.`);
  const data = await fetchMedia(ctx, url, kind);
  if (kind === "thumbnail") {
    const info = imageInfo(data);
    if (!info) throw brandError("Wyze sent an event thumbnail that is not a picture.");
    return { data, mimeType: info.mimeType };
  }
  if (!isMp4(data)) throw brandError("Wyze sent an event clip that is not an MP4 video.");
  return { data, mimeType: "video/mp4" };
}
