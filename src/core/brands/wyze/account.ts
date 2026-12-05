/**
 * Wyze sign-in status and account details, for the Wyze backend. Never a
 * token or key: the Key ID shows its last 4 characters only.
 * See docs/architecture/wyze-client.md and docs/architecture/commands.md#account.
 */

import type * as M from "../../model";
import type { WyzeContext } from "./backend";
import { BRAND } from "./errors";

export const ACCOUNT_PATHS = {
  userInfo: "/app/user/get_user_info",
} as const;

/** The plan name `accountInfo` reports for Cam Plus. */
export const CAM_PLUS = "Cam Plus";

/**
 * Signed in when the section holds tokens (a restart stays signed in; the
 * client refreshes them on first use). `pending` while a sign-in waits for
 * its code. Reads the section only: no request to Wyze.
 */
export async function wyzeStatus(ctx: WyzeContext, pending: boolean): Promise<M.BrandStatus> {
  const stored = await ctx.load();
  const signedIn = Boolean(stored.tokens);
  return {
    brand: BRAND,
    signedIn,
    pending,
    account: signedIn ? (stored.account ?? null) : null,
    keyIdLast4: signedIn && stored.keyId ? stored.keyId.slice(-4) : null,
    since: signedIn ? (stored.since ?? null) : null,
    storage: await ctx.deps.secrets.storage(),
  };
}

/**
 * Email, name and Cam Plus from `get_user_info`, read only. The camera count
 * comes from `account.get` itself. `cam_plus` is what the fake sends until
 * the capture (M3.11) shows where Wyze reports the plan; without it the
 * plan is null, never a guess.
 */
export async function wyzeAccountInfo(ctx: WyzeContext): Promise<M.AccountInfo> {
  const stored = await ctx.load();
  const client = await ctx.client();
  const data = ((await client.app<Record<string, unknown> | null>({ path: ACCOUNT_PATHS.userInfo, effect: "query" })) ?? {}) as Record<string, unknown>;
  const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
  return {
    email: text(data.email) ?? stored.account ?? null,
    name: text(data.nickname),
    plan: data.cam_plus === true ? CAM_PLUS : null,
  };
}
