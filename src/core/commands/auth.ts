/**
 * auth: sign-in state per brand. M1 has `auth.status`; sign-in and sign-out
 * land with the Wyze client in M3. Never a token or key: the key id shows its
 * last 4 characters only. Offered in the window and the CLI, never MCP.
 * See docs/architecture/commands.md#auth.
 */

import { z } from "zod";
import type { AuthStatus, BrandStatus } from "../model";
import { POLL, type Topic } from "../poll";
import { type AnyCommand, defineCommand } from "../spec";

/** Every cache topic, for commands that change who is signed in (demo scenarios, sign-in, sign-out). */
export const ALL_TOPICS: readonly Topic[] = ["account", "cameras", "streams", "events", "settings", "audit"];

/** One line for people about who is signed in. */
function summary(demo: boolean, brands: BrandStatus[], labels: Map<string, string>): string {
  const signedIn = brands.filter((b) => b.signedIn);
  if (demo) {
    const who = signedIn[0]?.account;
    return signedIn.length ? `Demo mode: signed in to the invented demo account${who ? ` (${who})` : ""}. Nothing real is touched.` : "Demo mode: signed out of the demo account.";
  }
  if (brands.length === 0) return "No camera brand is set up yet.";
  if (signedIn.length === 0) return "Not signed in to any camera brand.";
  return `Signed in to ${signedIn.map((b) => `${labels.get(b.brand) ?? b.brand}${b.account ? ` (${b.account})` : ""}`).join(", ")}.`;
}

export const commands: AnyCommand[] = [
  defineCommand({
    id: "auth.status",
    label: "Sign-in status",
    description: "Per brand: signed in or not, the account, the last 4 characters of the key id, since when, and where the session is kept.",
    icon: "key-round",
    params: z.object({}),
    effect: "query",
    scope: "account",
    surfaces: ["ui", "cli"],
    poll: POLL.account,
    run: async (ctx): Promise<AuthStatus> => {
      const brands = await Promise.all(ctx.backends.map((b) => b.status()));
      const labels = new Map(ctx.backends.map((b) => [b.brand, b.label]));
      return { demo: ctx.host.demo, signedIn: brands.some((b) => b.signedIn), brands, message: summary(ctx.host.demo, brands, labels) };
    },
  }),
];
