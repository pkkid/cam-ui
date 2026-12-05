/**
 * camera.snapshot: a still picture of one camera, with no new binary
 * (open question 3, answered 2026-12-05). The picture is a live frame from
 * the Cam UI window's `<video>` when the window is open and playing the
 * camera (the host's `images.live`, src/main/snapshot.ts), else the brand's
 * latest cloud thumbnail (`Backend.thumbnail`). The result says which
 * (`source`) and how old it is (`ageSec`).
 *
 * The window and the CLI write the picture to a file (the snapshot folder, or
 * the CLI's `out`) and answer its path; MCP answers the picture itself, which
 * src/cli/mcp.ts turns into an image block. Nothing else writes it to disk.
 * See docs/architecture/commands.md#camera and security.md#images.
 */

import { constants } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Picture } from "../backend";
import { CommandError } from "../errors";
import type { Camera, CameraId } from "../model";
import { type AnyCommand, type CommandContext, cameraParam, defineCommand } from "../spec";

export type SnapshotSource = "live" | "thumbnail";

/** What every snapshot result says about its picture. */
export type SnapshotMeta = {
  camera: CameraId;
  /** The camera's display name (its local name when set). */
  name: string;
  source: SnapshotSource;
  /** ISO time the picture was taken. */
  takenAt: string;
  /** Seconds between takenAt and the command running: 0 for live. */
  ageSec: number;
  width: number | null;
  height: number | null;
  mimeType: string;
};

/** The window and the CLI: the file it was written to. */
export type SavedSnapshot = SnapshotMeta & { path: string };

/** MCP: the picture as base64 `data` (an MCP image block). */
export type SnapshotImage = SnapshotMeta & { data: string };

export type SnapshotResult = SavedSnapshot | SnapshotImage;

const EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png" };

/** A camera name as a file name: letters, digits, spaces, `-` and `_` only, never a path. */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} _-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .trim();
  return cleaned || "Camera";
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-12-05 14.03.22", local time: sorts by time and is valid on every OS. */
export function fileStamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`;
}

/**
 * Writes the picture as a new file in `dir` (made when missing), never over
 * an existing one: "<base>.jpg", then "<base> (2).jpg" and so on. Mode 600:
 * a picture of a home is for its owner. Answers the absolute path.
 */
export async function writeNewFile(dir: string, base: string, ext: string, data: Uint8Array): Promise<string> {
  const folder = path.resolve(dir);
  await mkdir(folder, { recursive: true });
  for (let n = 1; n <= 100; n++) {
    const file = path.join(folder, `${base}${n === 1 ? "" : ` (${n})`}.${ext}`);
    // safeFileName keeps the name a plain file name; this is the second line.
    if (path.dirname(file) !== folder) throw new CommandError("bad_params", "That file name is not allowed.");
    try {
      const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try {
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
      return file;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new CommandError("bad_params", `Too many snapshots named "${base}" in ${folder}.`);
}

/** The CLI's `out`: a file (replaced when it exists) or an existing folder for a new file. */
async function writeOut(out: string, base: string, ext: string, data: Uint8Array): Promise<string> {
  const target = path.resolve(out);
  const info = await stat(target).catch(() => null);
  if (info?.isDirectory()) return writeNewFile(target, base, ext, data);
  const parent = await stat(path.dirname(target)).catch(() => null);
  if (!parent?.isDirectory()) throw new CommandError("bad_params", `The folder for ${out} does not exist.`);
  // A new private file renamed over the old one, so a replaced file never keeps wider permissions.
  const tmp = await writeNewFile(path.dirname(target), `.${path.basename(target)}.${process.pid}`, "tmp", data);
  try {
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  return target;
}

/** The live frame when the window plays the camera, else the brand's thumbnail, else null. */
async function takePicture(ctx: CommandContext, camera: Camera): Promise<{ picture: Picture; source: SnapshotSource } | null> {
  const live = await ctx.host.images?.live?.(camera.id).catch(() => null);
  if (live) return { picture: live, source: "live" };
  const backend = await ctx.backendFor(camera.id);
  const thumb = backend.thumbnail ? await backend.thumbnail(camera.id) : null;
  return thumb ? { picture: thumb, source: "thumbnail" } : null;
}

const toBase64 = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");

export const commands: AnyCommand[] = [
  defineCommand({
    id: "camera.snapshot",
    label: "Take a snapshot",
    description:
      "A still picture of a camera: a live frame when the Cam UI window is open and playing it, otherwise the camera brand's latest cloud thumbnail (`source` and `ageSec` say which and how old). Agents get the picture; the command line writes it to a file.",
    icon: "camera",
    params: z.object({
      camera: cameraParam,
      out: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("Command line only: the file to write (replaced when it exists), or a folder for a new file. Default: the snapshot folder."),
    }),
    effect: "query",
    needs: "snapshot",
    sensitive: "image",
    async run(ctx, params): Promise<SnapshotResult> {
      if (params.out !== undefined && ctx.surface !== "cli") throw new CommandError("bad_params", "out is for the command line only.");
      const camera = ctx.camera ?? (await ctx.resolve(params.camera));
      const taken = await takePicture(ctx, camera);
      if (!taken) {
        throw new CommandError("not_supported", `${camera.name} has no picture to snapshot now: it is not playing in the Cam UI window and has no cloud thumbnail.`, {
          capability: "snapshot",
        });
      }
      const { picture, source } = taken;
      const settings = await ctx.settings.get();
      const name = settings.cameras[camera.id]?.name ?? camera.name;
      const meta: SnapshotMeta = {
        camera: camera.id,
        name,
        source,
        takenAt: new Date(picture.takenAt).toISOString(),
        ageSec: source === "live" ? 0 : Math.max(0, Math.round((ctx.now() - picture.takenAt) / 1000)),
        width: picture.width,
        height: picture.height,
        mimeType: picture.mimeType,
      };
      // MCP: the picture itself, as an image block. Never written to disk.
      if (ctx.surface === "mcp") return { ...meta, data: toBase64(picture.data) };

      const ext = EXTENSIONS[picture.mimeType] ?? "img";
      const base = `${safeFileName(name)} ${fileStamp(picture.takenAt)}`;
      if (params.out !== undefined) return { ...meta, path: await writeOut(params.out, base, ext, picture.data) };
      const dir = settings.snapshotDir ?? ctx.host.images?.defaultDir ?? null;
      if (!dir) throw new CommandError("bad_params", "No snapshot folder is set. Choose one in Settings, or pass out on the command line.");
      return { ...meta, path: await writeNewFile(dir, base, ext, picture.data) };
    },
  }),
];
