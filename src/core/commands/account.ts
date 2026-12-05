/**
 * account: each brand's account as the brand reports it: email, name, plan
 * (read only, never upsold) and how many cameras it lists. The brand's `setup`
 * (field names and labels) lets Settings build its sign-in. Brands that are
 * not signed in are listed with `signedIn: false` and nulls.
 * See docs/architecture/commands.md#account.
 */

import { z } from "zod";
import type { Backend } from "../backend";
import type { AccountInfo, AccountSummary, SetupView } from "../model";
import { POLL } from "../poll";
import { type AnyCommand, defineCommand } from "../spec";

const NONE: AccountInfo = { email: null, name: null, plan: null };

/** The brand's setup for Settings' sign-in: names and labels, `secret` shown as `masked`. */
export function setupView(backend: Backend): SetupView {
  const s = backend.setup;
  return {
    kind: s.kind,
    fields: s.fields.map((f) => ({ name: f.name, label: f.label, masked: f.secret, ...(f.hint ? { hint: f.hint } : {}) })),
    secondFactor: s.kind === "account" && s.secondFactor,
  };
}

export const commands: AnyCommand[] = [
  defineCommand({
    id: "account.get",
    label: "Account",
    description: "Each signed-in brand's account: email, name, plan and camera count. Pass brand for one brand.",
    icon: "user-round",
    params: z.object({ brand: z.string().trim().min(1).optional().describe('A brand id, e.g. "wyze".') }),
    effect: "query",
    scope: "account",
    topic: "account",
    poll: POLL.account,
    run: async (ctx, p): Promise<AccountSummary[]> => {
      const backends: readonly Backend[] = p.brand !== undefined ? [ctx.backend(p.brand)] : ctx.backends;
      const cameras = await ctx.cameras();
      const out: AccountSummary[] = [];
      for (const backend of backends) {
        const status = await backend.status();
        // Without accountInfo, the status label (the account's email or name) stands in for the name.
        let info = NONE;
        if (status.signedIn) info = backend.accountInfo ? await backend.accountInfo() : { ...NONE, name: status.account };
        const owned = await Promise.all(cameras.map(async (c) => (await ctx.backendFor(c.id)) === backend));
        out.push({ brand: backend.brand, label: backend.label, signedIn: status.signedIn, ...info, cameras: owned.filter(Boolean).length, setup: setupView(backend) });
      }
      return out;
    },
  }),
];
