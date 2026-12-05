/**
 * camera: the cameras every signed-in brand lists, with the app's local
 * choices (local name, wall order, group, hidden) and their stream state.
 * M1 has the reads, M3 `camera.import`; the writes (rename, power, night
 * vision, ...) land in M4.
 * See docs/architecture/commands.md#camera.
 */

import { z } from "zod";
import { CommandError } from "../errors";
import type { AppSettings, BrandId, Camera, CameraId, CameraState, CameraView, StreamStatus } from "../model";
import { POLL } from "../poll";
import { type AnyCommand, type CommandContext, cameraParam, defineCommand } from "../spec";

/** A camera's state when the stream server does not report it: from the brand's view of the camera. */
function cameraState(camera: Camera, stream: StreamStatus | undefined): CameraState {
  if (stream) return stream.state;
  // No stream path the app can play it on.
  if (camera.path.preferred === null) return "unsupported";
  if (!camera.online) return "offline";
  if (!camera.on) return "off";
  return "connecting";
}

/** A camera with its local prefs and stream state. */
export function cameraView(camera: Camera, settings: AppSettings, stream?: StreamStatus): CameraView {
  const prefs = settings.cameras[camera.id] ?? {};
  const localName = prefs.name ?? null;
  // A group that no longer exists is no group.
  const group = prefs.group && settings.groups.includes(prefs.group) ? prefs.group : null;
  return {
    ...camera,
    path: { ...camera.path, override: prefs.path ?? camera.path.override },
    displayName: localName ?? camera.name,
    localName,
    state: cameraState(camera, stream),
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
async function streamsById(ctx: CommandContext): Promise<Map<string, StreamStatus>> {
  const list = await ctx.streams.status().catch(() => [] as StreamStatus[]);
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
      const settings = await ctx.settings.get();
      let group: string | null = null;
      if (p.group !== undefined) {
        group = settings.groups.find((g) => g.toLowerCase() === p.group?.toLowerCase()) ?? null;
        if (!group) throw new CommandError("bad_params", `No group named "${p.group}".`);
      }
      const streams = await streamsById(ctx);
      const views = (await ctx.cameras()).map((c) => cameraView(c, settings, streams.get(c.id)));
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
      const [settings, stream] = await Promise.all([ctx.settings.get(), ctx.streams.status(camera.id).catch(() => [] as StreamStatus[])]);
      return cameraView(camera, settings, stream.find((s) => s.camera === camera.id));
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
];
