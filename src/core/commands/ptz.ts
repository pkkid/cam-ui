/**
 * ptz: pan and tilt for cameras with `ptz` (Pan models). Each command goes
 * to the stream server (`ctx.streams.ptz`), which sends it over the
 * camera's stream session: never the cloud. A move is one step per call
 * (the window repeats it while a direction is held); presets and tracking
 * come later. See docs/architecture/commands.md#ptz.
 */

import { z } from "zod";
import { CommandError } from "../errors";
import type { Camera, CameraId, PtzDirection } from "../model";
import { type AnyCommand, type CommandContext, cameraParam, defineCommand } from "../spec";
import type { PtzAction } from "../streams";

/** The stream server's limits (docs/architecture/stream-server.md#pan-and-tilt). */
export const PTZ_LIMITS = { pan: 180, tilt: 90, maxSteps: 5 } as const;

export type PtzResult = { camera: CameraId; message: string };

const target = async (ctx: CommandContext, ref: string): Promise<Camera> => ctx.camera ?? (await ctx.resolve(ref));

async function nameOf(ctx: CommandContext, camera: Camera): Promise<string> {
  return (await ctx.settings.get()).cameras[camera.id]?.name ?? camera.name;
}

/** Sends one action to the stream server; one without pan and tilt answers `not_supported`. */
async function send(ctx: CommandContext, camera: Camera, action: PtzAction): Promise<void> {
  if (!ctx.streams.ptz) throw new CommandError("not_supported", `${camera.name} cannot pan or tilt here.`, { capability: "ptz" });
  await ctx.streams.ptz(camera.id, action);
}

export const commands: AnyCommand[] = [
  defineCommand({
    id: "camera.ptz.move",
    label: "Pan or tilt camera",
    description: `Moves a Pan camera one step (or up to ${PTZ_LIMITS.maxSteps}) up, down, left or right. A step is about 10 degrees of pan or 5 of tilt. Call again to keep moving.`,
    icon: "move",
    params: z.object({
      camera: cameraParam,
      direction: z.enum(["up", "down", "left", "right"]).describe("up, down, left or right."),
      steps: z.number().int().min(1).max(PTZ_LIMITS.maxSteps).default(1).describe(`Steps to move, 1 to ${PTZ_LIMITS.maxSteps} (default 1).`),
    }),
    effect: "write",
    needs: "ptz",
    run: async (ctx, p): Promise<PtzResult> => {
      const camera = await target(ctx, p.camera);
      const direction: PtzDirection = p.direction;
      await send(ctx, camera, { kind: "ptz_move", direction, steps: p.steps });
      return { camera: camera.id, message: `Requested that ${await nameOf(ctx, camera)} move ${direction}.` };
    },
  }),

  defineCommand({
    id: "camera.ptz.goto",
    label: "Point camera",
    description: `Points a Pan camera at an absolute position: pan -${PTZ_LIMITS.pan} to ${PTZ_LIMITS.pan} and tilt -${PTZ_LIMITS.tilt} to ${PTZ_LIMITS.tilt}, in whole degrees; 0, 0 is home.`,
    icon: "crosshair",
    params: z.object({
      camera: cameraParam,
      pan: z.number().int().min(-PTZ_LIMITS.pan).max(PTZ_LIMITS.pan).describe(`Pan in degrees, -${PTZ_LIMITS.pan} to ${PTZ_LIMITS.pan}; left is negative.`),
      tilt: z.number().int().min(-PTZ_LIMITS.tilt).max(PTZ_LIMITS.tilt).describe(`Tilt in degrees, -${PTZ_LIMITS.tilt} to ${PTZ_LIMITS.tilt}; down is negative.`),
    }),
    effect: "write",
    needs: "ptz",
    run: async (ctx, p): Promise<PtzResult> => {
      const camera = await target(ctx, p.camera);
      await send(ctx, camera, { kind: "ptz_goto", pan: p.pan, tilt: p.tilt });
      return { camera: camera.id, message: `Requested pan ${p.pan}°, tilt ${p.tilt}° for ${await nameOf(ctx, camera)}.` };
    },
  }),

  defineCommand({
    id: "camera.ptz.home",
    label: "Pan camera home",
    description: "Turns a Pan camera back to its home position.",
    icon: "house",
    params: z.object({ camera: cameraParam }),
    effect: "write",
    needs: "ptz",
    run: async (ctx, p): Promise<PtzResult> => {
      const camera = await target(ctx, p.camera);
      await send(ctx, camera, { kind: "ptz_home" });
      return { camera: camera.id, message: `Requested that ${await nameOf(ctx, camera)} return to Home.` };
    },
  }),
];
