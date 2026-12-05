/**
 * stream: the local stream server. M1 has `stream.status`; connect, restart,
 * quality and path land with the stream server in M2. Local only: no brand
 * calls. See docs/architecture/commands.md#stream.
 */

import { z } from "zod";
import type { StreamStatus } from "../model";
import { POLL } from "../poll";
import { type AnyCommand, defineCommand, ref } from "../spec";

export const commands: AnyCommand[] = [
  defineCommand({
    id: "stream.status",
    label: "Stream status",
    description:
      "Each camera's stream from the local stream server: state, path, route (LAN or relay), codec, resolution, fps, bitrate, since when, and the last error. Pass camera for one camera. Local only, cheap to poll.",
    icon: "activity",
    params: z.object({ camera: ref("camera").optional() }),
    effect: "query",
    needs: null,
    topic: "streams",
    poll: POLL.streams,
    run: async (ctx): Promise<StreamStatus[]> => {
      // The engine resolved `camera` (an id or a name) into ctx.camera.
      if (ctx.camera) return ctx.streams.status(ctx.camera.id);
      // Only cameras the brands still list: the stream server may know a camera an account dropped.
      const known = new Set((await ctx.cameras()).map((c) => c.id));
      return (await ctx.streams.status()).filter((s) => known.has(s.camera));
    },
  }),
];
