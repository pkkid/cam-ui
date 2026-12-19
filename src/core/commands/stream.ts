/**
 * stream: the local stream server. Status, WebRTC signaling for the window's
 * player, reconnect, and the per-camera quality and path choices (kept in
 * settings.json, so they survive a restart; the host builds each camera's
 * `StreamCamera` from them). Local only, except `stream.restart` (Retry),
 * which reads the camera afresh from its brand before it redials.
 * See docs/architecture/commands.md#stream.
 */

import { z } from "zod";
import { CommandError } from "../errors";
import type { AppSettings, CameraId, CameraPrefs, Quality, StreamPath, StreamStatus } from "../model";
import { POLL } from "../poll";
import { type AnyCommand, cameraParam, type CommandContext, defineCommand, ref } from "../spec";

/** `stream.path.set`'s value for the brand's own choice. */
export const AUTO_PATH = "auto";

/** The largest SDP offer accepted; real offers are a few KB. */
export const MAX_OFFER = 64 * 1024;

/** Saves one camera's stream prefs (`path`, `quality`), leaving its other prefs alone. */
async function savePrefs(ctx: CommandContext, camera: CameraId, patch: Pick<CameraPrefs, "path" | "quality">): Promise<AppSettings> {
  const settings = await ctx.settings.get();
  const prefs: CameraPrefs = { ...settings.cameras[camera], ...patch };
  return ctx.settings.update({ cameras: { ...settings.cameras, [camera]: prefs } });
}

export type StreamQualityResult = { camera: CameraId; quality: Quality };
export type StreamPathResult = { camera: CameraId; path: StreamPath | null };

export const commands: AnyCommand[] = [
  defineCommand({
    id: "stream.status",
    label: "Stream status",
    description:
      "Each camera's stream from the local stream server: state, path and why (model, override, or fallback after repeated failures), route (lan, direct or relay), codec, resolution, fps, bitrate, source packet and keyframe counts, viewers, since when, recent connection history and the last error. Pass camera for one camera. Local only, cheap to poll.",
    icon: "activity",
    params: z.object({ camera: ref("camera").optional() }),
    effect: "query",
    needs: null,
    topic: "streams",
    poll: POLL.streams,
    run: async (ctx): Promise<StreamStatus[]> => {
      // The engine resolved `camera` (an id or a name) into ctx.camera.
      if (ctx.camera) return ctx.streams.status(ctx.camera.id, [ctx.camera]);
      // Only cameras the brands still list: the stream server may know a camera an account dropped.
      const cameras = await ctx.cameras();
      const known = new Set(cameras.map((c) => c.id));
      return (await ctx.streams.status(undefined, cameras)).filter((s) => known.has(s.camera));
    },
  }),

  defineCommand({
    id: "stream.connect",
    label: "Connect to stream",
    description: "WebRTC signaling for the window's player: an SDP offer in, the stream server's SDP answer out.",
    icon: "play",
    params: z.object({
      camera: cameraParam,
      // Not trimmed: an SDP ends in CRLF, and the stream server refuses one without it.
      offer: z.string().max(MAX_OFFER).refine((s) => s.trim() !== "", "The offer is empty.").describe("The player's SDP offer."),
    }),
    effect: "query",
    needs: null,
    // Only the window plays video; the CLI and MCP never get an SDP answer.
    surfaces: ["ui"],
    run: async (ctx, p): Promise<{ answer: string }> => {
      const camera = ctx.camera ?? (await ctx.resolve(p.camera));
      return { answer: await ctx.streams.connect(camera.id, p.offer) };
    },
  }),

  ...(["start", "stop"] as const).map(action => defineCommand({
    id: `stream.talk.${action}`,
    label: action === "start" ? "Start talking" : "Stop talking",
    description: "Hold to talk through the live viewer on a camera with a speaker.",
    icon: "mic",
    params: z.object({ camera: cameraParam, viewer: z.uuid() }),
    effect: "write",
    needs: "talk",
    surfaces: ["ui"],
    run: async (ctx, p) => {
      if (!ctx.streams.talk) throw new CommandError("not_supported", "Talk is unavailable on this stream.");
      return ctx.streams.talk((ctx.camera ?? await ctx.resolve(p.camera)).id, p.viewer, action);
    },
  })),

  defineCommand({
    id: "stream.restart",
    label: "Reconnect stream",
    description:
      "Reconnects one camera's stream (Retry): reads its address and keys afresh from its brand, then always redials it on the local stream server, also after the stream server gave up. Retry starts again on the preferred path unless a path is pinned. The camera itself keeps running. With cached, rearm the current path without refreshing account details.",
    icon: "refresh-cw",
    params: z.object({ camera: cameraParam, cached: z.boolean().optional() }),
    effect: "write",
    needs: null,
    invalidates: ["streams"],
    run: async (ctx, p): Promise<{ camera: CameraId }> => {
      const camera = ctx.camera ?? (await ctx.resolve(p.camera));
      await ctx.streams.restart(camera.id, p.cached);
      return { camera: camera.id };
    },
  }),

  defineCommand({
    id: "stream.quality.set",
    label: "Set stream quality",
    description: "Streams one camera in HD or SD. Kept per camera on this computer unless save is false.",
    icon: "gauge",
    params: z.object({
      camera: cameraParam,
      quality: z.enum(["hd", "sd"]).describe("hd or sd."),
      save: z.boolean().default(true).describe("Keep the choice in settings (default true). False only switches the running stream, and does nothing when the camera has a saved quality: the wall's tile-size choice."),
    }),
    effect: "write",
    needs: "quality",
    invalidates: ["streams", "settings"],
    run: async (ctx, p): Promise<StreamQualityResult> => {
      const camera = ctx.camera ?? (await ctx.resolve(p.camera));
      // An unsaved switch (the wall's tile-size choice) never overrides a saved one.
      const saved = p.save ? undefined : (await ctx.settings.get()).cameras[camera.id]?.quality;
      if (saved) return { camera: camera.id, quality: saved };
      // The stream server first: a camera it cannot switch keeps its old choice.
      await ctx.streams.setQuality(camera.id, p.quality);
      if (p.save) await savePrefs(ctx, camera.id, { quality: p.quality });
      return { camera: camera.id, quality: p.quality };
    },
  }),

  defineCommand({
    id: "stream.path.set",
    label: "Set stream path",
    description: 'Overrides how one camera streams: "auto" for the brand\'s own choice, or a path its brand offers (Wyze: tutk, webrtc). Kept per camera on this computer.',
    icon: "route",
    params: z.object({
      camera: cameraParam,
      path: z
        .string()
        .trim()
        .toLowerCase()
        .min(1)
        .describe('"auto", or a path the camera\'s brand offers.'),
    }),
    effect: "write",
    needs: "stream_path",
    invalidates: ["cameras", "streams", "settings"],
    run: async (ctx, p): Promise<StreamPathResult> => {
      const camera = ctx.camera ?? (await ctx.resolve(p.camera));
      const offered = camera.path.offered ?? [];
      if (p.path !== AUTO_PATH && !offered.includes(p.path)) {
        const choices = [AUTO_PATH, ...offered].join(", ");
        throw new CommandError("bad_params", `${camera.name} has no stream path "${p.path}". Choose one of: ${choices}.`);
      }
      const path = p.path === AUTO_PATH ? null : p.path;
      await savePrefs(ctx, camera.id, { path });
      return { camera: camera.id, path };
    },
  }),
];
