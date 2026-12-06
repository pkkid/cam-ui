/**
 * Events: what each camera's brand recorded (motion, sound, person, ...).
 * `event.list` and `event.get` read them; `event.clip.save` writes one
 * event's clip to an MP4 file. The window shows thumbnails and clips through
 * opaque `cam-media://event/<id>/<kind>` refs that the host serves from core
 * (src/core/media.ts, src/main/media.ts); a brand's media URL never leaves
 * the backend. See docs/architecture/commands.md#event and security.md#images.
 */

import { stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Backend, EventMedia } from "../backend";
import { CommandError } from "../errors";
import { type AppSettings, type Camera, type CameraEvent, type CameraId, type EventDetail, type EventId, type EventMediaKind, EVENT_TYPES, type EventView, type SavedClip } from "../model";
import { POLL } from "../poll";
import { type AnyCommand, type CommandContext, defineCommand, ref } from "../spec";
import { fileStamp, safeFileName, writeNewFile } from "./snapshot";

/** The scheme the host serves event media on, to the app's own window only. */
export const EVENT_MEDIA_SCHEME = "cam-media";

/** The opaque ref for one event's thumbnail or clip: `cam-media://event/<id>/<kind>`. */
export const eventMediaRef = (id: EventId, kind: EventMediaKind): string => `${EVENT_MEDIA_SCHEME}://event/${encodeURIComponent(id)}/${kind}`;

/** The event id and kind in a ref, or null when it is not one. */
export function parseEventMediaRef(url: string): { id: EventId; kind: EventMediaKind } | null {
  const m = /^cam-media:\/\/event\/([^/?#]+)\/(thumbnail|clip)$/.exec(url);
  if (!m?.[1]) return null;
  try {
    return { id: decodeURIComponent(m[1]), kind: m[2] as EventMediaKind };
  } catch {
    return null;
  }
}

/** Most events `event.list` answers when no limit is given. */
export const DEFAULT_EVENT_LIMIT = 200;
export const MAX_EVENT_LIMIT = 1000;

const displayName = (camera: Camera, settings: AppSettings) => settings.cameras[camera.id]?.name ?? camera.name;

const toBase64 = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");

/** Every signed-in backend that lists events, with its cameras that have them. */
async function eventSources(ctx: CommandContext, only: Camera[] | null): Promise<{ backend: Backend; cameras: Camera[] }[]> {
  const cameras = only ?? (await ctx.cameras()).filter((c) => c.capabilities.includes("events"));
  const byBackend = new Map<Backend, Camera[]>();
  for (const camera of cameras) {
    const backend = await ctx.backendFor(camera.id);
    if (typeof backend.events !== "function") continue;
    byBackend.set(backend, [...(byBackend.get(backend) ?? []), camera]);
  }
  return [...byBackend].map(([backend, list]) => ({ backend, cameras: list }));
}

/** Newest first, then by id so equal times keep one order. */
const newestFirst = (a: CameraEvent, b: CameraEvent) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id);

/**
 * An optional Backend method: one event by id, or null when the backend has
 * no such event. A brand that can read one event cheaply (Wyze: one camera,
 * a narrow window) declares it, so `event.get` and `event.clip.save` never
 * search a whole list. Declared here until it joins Backend in backend.ts.
 */
declare module "../backend" {
  interface Backend {
    event?(id: EventId): Promise<CameraEvent | null>;
  }
}

/** One event by id from any backend, with its camera and the backend that has it. Unknown: bad_params. */
async function findEvent(ctx: CommandContext, id: EventId): Promise<{ event: CameraEvent; camera: Camera; backend: Backend }> {
  const cameras = await ctx.cameras();
  for (const { backend, cameras: list } of await eventSources(ctx, null)) {
    const found =
      typeof backend.event === "function" ? await backend.event(id) : (await backend.events?.({ cameras: list.map((c) => c.id), limit: MAX_EVENT_LIMIT }))?.find((e) => e.id === id);
    if (!found) continue;
    const camera = cameras.find((c) => c.id === found.camera);
    if (camera) return { event: found, camera, backend };
  }
  throw new CommandError("bad_params", `No event matches "${id}".`);
}

async function media(backend: Backend, id: EventId, kind: EventMediaKind): Promise<EventMedia> {
  if (typeof backend.eventMedia !== "function") throw new CommandError("not_supported", "This camera's brand has no event media.", { capability: "event_clips" });
  return backend.eventMedia(id, kind);
}

const eventParam = z.string().trim().min(1).describe("An event id, from event.list.");

export const commands: AnyCommand[] = [
  defineCommand({
    id: "event.list",
    label: "List events",
    description:
      "Motion, sound, person and other events the camera brand stored, newest first, from every camera that has events (or only the cameras given), with each camera's display name.",
    icon: "list-video",
    params: z.object({
      cameras: z.array(ref("camera")).min(1).max(50).optional().describe("Only these cameras (ids or exact names)."),
      types: z.array(z.enum(EVENT_TYPES)).min(1).optional().describe("Only these event types."),
      since: z.iso.datetime({ offset: true }).optional().describe("Only events at or after this ISO 8601 time."),
      limit: z.number().int().min(1).max(MAX_EVENT_LIMIT).optional().describe(`Most events to list (default ${DEFAULT_EVENT_LIMIT}).`),
    }),
    effect: "query",
    needs: "events",
    topic: "events",
    poll: POLL.events,
    async run(ctx, p): Promise<EventView[]> {
      let only: Camera[] | null = null;
      if (p.cameras) {
        only = [];
        for (const r of p.cameras) {
          const camera = await ctx.resolve(r);
          ctx.require(camera, "events");
          if (!only.some((c) => c.id === camera.id)) only.push(camera);
        }
      }
      const limit = p.limit ?? DEFAULT_EVENT_LIMIT;
      const since = p.since === undefined ? undefined : new Date(p.since).toISOString();
      const settings = await ctx.settings.get();
      const out: EventView[] = [];
      for (const { backend, cameras } of await eventSources(ctx, only)) {
        const names = new Map<CameraId, string>(cameras.map((c) => [c.id, displayName(c, settings)]));
        const events = (await backend.events?.({ cameras: cameras.map((c) => c.id), ...(p.types ? { types: p.types } : {}), ...(since ? { since } : {}), limit })) ?? [];
        for (const e of events) {
          const name = names.get(e.camera);
          if (name !== undefined) out.push({ ...e, name });
        }
      }
      return out.sort(newestFirst).slice(0, limit);
    },
  }),

  defineCommand({
    id: "event.get",
    label: "Event details",
    description:
      "One event: camera, type, time, length and whether it has a clip, with cam-media refs the Cam UI window plays. On the command line and for agents, the thumbnail picture too while Allow camera images is on.",
    icon: "film",
    params: z.object({ event: eventParam }),
    effect: "query",
    needs: "events",
    // No topic: never cached, since the result can carry a picture.
    async run(ctx, p): Promise<EventDetail> {
      const { event, camera, backend } = await findEvent(ctx, p.event);
      ctx.require(camera, "events");
      const settings = await ctx.settings.get();
      const clip = event.hasClip && camera.capabilities.includes("event_clips");
      const detail: EventDetail = {
        ...event,
        name: displayName(camera, settings),
        thumbnail: eventMediaRef(event.id, "thumbnail"),
        clip: clip ? eventMediaRef(event.id, "clip") : null,
      };
      // The window shows the refs. The CLI and MCP get the picture only with Allow camera images on.
      if (ctx.surface === "ui" || !settings.allowImages) return detail;
      const thumb = await media(backend, event.id, "thumbnail");
      return { ...detail, data: toBase64(thumb.data), mimeType: thumb.mimeType };
    },
  }),

  defineCommand({
    id: "event.clip.save",
    label: "Save clip",
    description:
      "Saves an event's clip as an MP4 in the snapshot folder (or path), never over an existing file, readable only by you. Answers the file's path, never the video.",
    icon: "download",
    params: z.object({
      event: eventParam,
      path: z.string().trim().min(1).optional().describe("A folder to save into instead of the snapshot folder (made when missing), or a new file name ending in .mp4."),
      out: z.string().trim().min(1).optional().describe("Command line only: the same as path."),
    }),
    effect: "write",
    needs: "event_clips",
    sensitive: "image",
    async run(ctx, p): Promise<SavedClip> {
      if (p.out !== undefined && ctx.surface !== "cli") throw new CommandError("bad_params", "out is for the command line only.");
      if (p.out !== undefined && p.path !== undefined) throw new CommandError("bad_params", "Pass path or out, not both.");
      const { event, camera, backend } = await findEvent(ctx, p.event);
      ctx.require(camera, "event_clips");
      if (!event.hasClip) throw new CommandError("bad_params", "That event has no clip.");
      const settings = await ctx.settings.get();
      const name = displayName(camera, settings);
      let dir: string | null = null;
      let base = `${safeFileName(name)} ${fileStamp(Date.parse(event.at))} ${event.type}`;
      const chosen = p.path ?? p.out;
      if (chosen !== undefined) {
        const target = path.resolve(chosen);
        const info = await stat(target).catch(() => null);
        if (info?.isDirectory()) dir = target;
        else if (info) throw new CommandError("bad_params", `${chosen} already exists. Clips are never saved over a file.`);
        // A new file name ending in .mp4: exactly that file. Anything else is a folder, made when missing.
        else if (/\.mp4$/i.test(target)) [dir, base] = [path.dirname(target), path.basename(target).slice(0, -4)];
        else dir = target;
      }
      dir ??= settings.snapshotDir ?? ctx.host.images?.defaultDir ?? null;
      if (!dir) throw new CommandError("bad_params", "No snapshot folder is set. Choose one in Settings, or pass path.");
      const clip = await media(backend, event.id, "clip");
      const file = await writeNewFile(dir, base, "mp4", clip.data);
      return { ...event, name, path: file, bytes: clip.data.byteLength, mimeType: clip.mimeType };
    },
  }),
];
