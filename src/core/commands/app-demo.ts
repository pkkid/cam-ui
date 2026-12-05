/**
 * `app.demo.set`: "Restart in demo mode" and leaving it, as Mesh UI's
 * command of the same id. It needs the window's host action
 * (`ctx.host.actions.relaunch`); without it (CLI, MCP) it answers
 * `bad_params` "Only in the Cam UI window." No brand calls.
 * See docs/architecture/commands.md#app.
 *
 * Its own file so the app area (commands/app.ts) stays with the story that
 * owns it; the id is still `app.*`.
 */

import { z } from "zod";
import { CommandError } from "../errors";
import { type AnyCommand, defineCommand, HOST_ONLY } from "../spec";

export const commands: AnyCommand[] = [
  defineCommand({
    id: "app.demo.set",
    label: "Demo mode",
    description: "Restarts Cam UI in demo mode (invented cameras, nothing real changes) or back to your accounts. Only in the Cam UI window.",
    icon: "flask-conical",
    params: z.object({ enabled: z.boolean().describe("true for demo mode, false for your accounts.") }),
    effect: "write",
    scope: "app",
    surfaces: ["ui", "cli"],
    run: async (ctx, { enabled }): Promise<{ demo: boolean; restarting: boolean }> => {
      const relaunch = ctx.host.actions?.relaunch;
      if (!relaunch) throw new CommandError("bad_params", HOST_ONLY);
      if (enabled === ctx.host.demo) return { demo: enabled, restarting: false };
      await relaunch.demo(enabled);
      return { demo: enabled, restarting: true };
    },
  }),
];
