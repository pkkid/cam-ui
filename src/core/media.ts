/**
 * Event media for the window: thumbnails and clips behind `cam-media://`
 * (docs/architecture/security.md#event-media).
 *
 * - `parseMediaUrl`: the window's refs, `cam-media://event/<id>/thumbnail`
 *   and `.../clip`, built by `eventMediaRef` (src/core/commands/event.ts). A
 *   ref names only the event id and the kind: never a brand URL, a camera
 *   key or a token.
 * - `event.media`: the internal, window-only read the host's `cam-media://`
 *   handler (src/main/media.ts) runs through `engine.execute`, beside
 *   `event.get`. It asks the backend that knows the event for the bytes and
 *   answers them with their MIME type. Not on the CLI or MCP, which get
 *   pictures only through `event.get` and `event.clip.save` behind Allow
 *   camera images.
 * - A small in-memory LRU per backend, by event and kind, with a byte cap,
 *   so a `<video>` seeking with range requests fetches a clip once, and
 *   requests that arrive together share one fetch. Nothing is ever written
 *   to disk.
 */

import { z } from "zod";
import type { Backend } from "./backend";
import { CommandError } from "./errors";
import { EVENT_MEDIA_SCHEME, parseEventMediaRef } from "./commands/event";
import type { Capability, EventId, EventMediaKind } from "./model";
import { type AnyCommand, defineCommand } from "./spec";

export const MEDIA_SCHEME = EVENT_MEDIA_SCHEME;
export const MEDIA_KINDS = ["thumbnail", "clip"] as const satisfies readonly EventMediaKind[];
export type MediaKind = EventMediaKind;

/** Longest event id a ref may carry. */
export const MAX_EVENT_ID = 256;
/** Bytes of media the LRU keeps per backend: a few clips, not an archive. */
export const MEDIA_CACHE_BYTES = 128 * 1024 * 1024;
/** How long the LRU keeps an item: long enough for a clip's range requests, short enough that a gone event soon answers 404. */
export const MEDIA_TTL_MS = 10 * 60 * 1000;
/**
 * Media larger than this is served but never kept. As large as the largest
 * clip a brand fetches (Wyze: 64 MB), so every clip a brand serves is kept
 * and a `<video>`'s range requests and seeks never fetch it again.
 */
export const MEDIA_ITEM_BYTES = 64 * 1024 * 1024;

/**
 * The event and kind a `cam-media://` URL names (event.ts `parseEventMediaRef`,
 * the refs `event.get` hands out), or null for anything else: a 404.
 */
export function parseMediaUrl(url: string): { event: EventId; kind: MediaKind } | null {
  const ref = parseEventMediaRef(url);
  if (!ref || !ref.id.trim() || ref.id.length > MAX_EVENT_ID) return null;
  return { event: ref.id, kind: ref.kind };
}

/** The MIME type from the bytes themselves; the kind's usual type when they say nothing. */
export function sniffMime(data: Uint8Array, kind: MediaKind): string {
  const at = (i: number) => data[i] ?? -1;
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "image/png";
  const head = new TextDecoder().decode(data.subarray(0, 64)).trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && kind === "thumbnail")) return "image/svg+xml";
  if (at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70) return "video/mp4";
  if (at(0) === 0x1a && at(1) === 0x45 && at(2) === 0xdf && at(3) === 0xa3) return "video/webm";
  return kind === "clip" ? "video/mp4" : "image/jpeg";
}

export type MediaItem = { data: Uint8Array; mimeType: string };

/** What `event.media` answers: the bytes and their type. Window only. */
export type EventMediaResult = { event: EventId; kind: MediaKind; mimeType: string; size: number; data: Uint8Array };

export interface MediaCache {
  get(key: string): MediaItem | undefined;
  set(key: string, item: MediaItem): void;
  /** One fetch per key at a time: callers that ask while it runs share it. */
  load(key: string, fetch: () => Promise<MediaItem>): Promise<MediaItem>;
  bytes(): number;
  keys(): string[];
  clear(): void;
}

/**
 * An in-memory LRU of media by key, capped by total bytes. An item lives at
 * most `ttlMs`, so an event the brand no longer has answers 404 again soon.
 * Never touches disk.
 */
export function createMediaCache(opts: { maxBytes?: number; maxItemBytes?: number; ttlMs?: number; now?: () => number } = {}): MediaCache {
  const maxBytes = opts.maxBytes ?? MEDIA_CACHE_BYTES;
  const maxItem = Math.min(opts.maxItemBytes ?? MEDIA_ITEM_BYTES, maxBytes);
  const ttl = opts.ttlMs ?? MEDIA_TTL_MS;
  const now = opts.now ?? Date.now;
  const items = new Map<string, MediaItem & { expires: number }>();
  const inflight = new Map<string, Promise<MediaItem>>();
  let total = 0;
  /** Bumped by clear(): a read that started before it neither refills the cache nor answers. */
  let generation = 0;
  const drop = (key: string) => {
    const old = items.get(key);
    if (!old) return;
    items.delete(key);
    total -= old.data.byteLength;
  };
  const cache: MediaCache = {
    get(key) {
      const hit = items.get(key);
      if (!hit) return undefined;
      drop(key);
      if (now() >= hit.expires) return undefined;
      // Most recently used goes last.
      items.set(key, hit);
      total += hit.data.byteLength;
      return { data: hit.data, mimeType: hit.mimeType };
    },
    set(key, item) {
      drop(key);
      if (item.data.byteLength > maxItem) return;
      items.set(key, { data: item.data, mimeType: item.mimeType, expires: now() + ttl });
      total += item.data.byteLength;
      for (const [k, v] of items) {
        if (total <= maxBytes) break;
        items.delete(k);
        total -= v.data.byteLength;
      }
    },
    load(key, fetch) {
      const hit = cache.get(key);
      if (hit) return Promise.resolve(hit);
      const running = inflight.get(key);
      if (running) return running;
      const started = generation;
      const p = fetch().then((item) => {
        if (generation !== started) throw new Error("The media was dropped while it was read.");
        cache.set(key, item);
        return item;
      });
      inflight.set(key, p);
      // Only this read's own entry: after a clear() a newer read may own the key.
      const done = () => {
        if (inflight.get(key) === p) inflight.delete(key);
      };
      p.then(done, done);
      return p;
    },
    bytes: () => total,
    keys: () => [...items.keys()],
    clear() {
      items.clear();
      inflight.clear();
      total = 0;
      generation++;
    },
  };
  return cache;
}

/** One cache per backend, so engines in one process (tests, the CLI) never share media. */
const caches = new WeakMap<Backend, MediaCache>();
export function mediaCacheFor(backend: Backend): MediaCache {
  let cache = caches.get(backend);
  if (!cache) {
    cache = createMediaCache();
    caches.set(backend, cache);
  }
  return cache;
}

/** Drops every backend's media: on a session change or a demo reset, when an event id may name another event. */
export function clearMediaCaches(backends: readonly Backend[]): void {
  for (const backend of backends) caches.get(backend)?.clear();
}

/** The capability a backend declares for each kind (backend.ts `CAPABILITY_METHODS`). */
const KIND_CAPABILITY: Record<MediaKind, Capability> = { thumbnail: "events", clip: "event_clips" };

export const commands: AnyCommand[] = [
  defineCommand({
    id: "event.media",
    label: "Event media",
    description: "The window's read behind cam-media:// refs: one event's thumbnail or clip as bytes, from memory when it was read lately.",
    icon: "film",
    params: z.object({
      event: z.string().trim().min(1).max(MAX_EVENT_ID).describe("The event id."),
      kind: z.enum(MEDIA_KINDS).describe("thumbnail or clip."),
    }),
    effect: "query",
    scope: "app",
    // Only the window's cam-media:// handler: the CLI and MCP see pictures behind Allow camera images.
    surfaces: ["ui"],
    sensitive: "image",
    run: async (ctx, p): Promise<EventMediaResult> => {
      const capability = KIND_CAPABILITY[p.kind];
      const key = `${p.kind}|${p.event}`;
      let missing: unknown = null;
      for (const backend of ctx.backends) {
        if (!backend.eventMedia || !backend.capabilities.includes(capability)) continue;
        const cache = mediaCacheFor(backend);
        // Signed out: its media goes with the session.
        if (!(await backend.status()).signedIn) {
          cache.clear();
          continue;
        }
        let item = cache.get(key);
        if (!item) {
          const fetchMedia = backend.eventMedia.bind(backend);
          try {
            item = await cache.load(key, async () => {
              const media = await fetchMedia(p.event, p.kind);
              // The backend's type; the bytes' own when it gives none.
              return { data: media.data, mimeType: media.mimeType || sniffMime(media.data, p.kind) };
            });
          } catch (err) {
            // Not this backend's event: ask the next one.
            if ((err as { code?: unknown }).code === "bad_params") {
              missing = err;
              continue;
            }
            throw err;
          }
        }
        return { event: p.event, kind: p.kind, mimeType: item.mimeType, size: item.data.byteLength, data: item.data };
      }
      throw missing ?? new CommandError("bad_params", "No event matches that id.");
    },
  }),
];
