/**
 * Wyze sign-in, the second factor and sign-out, for the Wyze backend.
 * See docs/architecture/wyze-client.md (Sign-in) and docs/ux/pages/sign-in.md.
 *
 * - `login` sends the email, the password hashed as Wyze's apps do, and the
 *   developer API key as the `keyid` and `apikey` headers. When Wyze asks for
 *   a second factor it answers `needs_verification` (TOTP preferred; SMS
 *   asks Wyze to send the code first).
 * - Between `login` and `verify` the pending sign-in (email, the password's
 *   hash, the API key, Wyze's verification id) is held in memory only, for
 *   PENDING_MS, and dropped once signed in or on any failure other than a
 *   wrong code or a rate limit (those leave it for the person to try again).
 * - Tokens, Key ID and API Key go to the brand's SecretStore section; the
 *   password, plain or hashed, never does.
 * - Nothing here retries: a failed sign-in is the person's to retry.
 */

import { BackendError } from "../../errors";
import type * as M from "../../model";
import type { WyzeContext } from "./backend";
import { hashPassword, type WyzeTokens } from "./client";
import { AUTH_CODES, BRAND, brandError, formatWait } from "./errors";

export const AUTH_PATHS = {
  login: "/api/user/login",
  sendSmsCode: "/user/login/sendSmsCode",
} as const;

/** How long a sign-in waits for its code before it must start again. */
export const PENDING_MS = 10 * 60_000;

/** Wyze's names for its second factors. */
const MFA = { totp: "TotpVerificationCode", sms: "PrimaryPhone" } as const;

export const HINTS = {
  totp: "Enter the code from your authenticator app.",
  sms: "Enter the code sent to your phone.",
} as const;

type ApiKey = { keyId: string; apiKey: string };

type Pending = {
  email: string;
  /** The password as Wyze takes it (hashed), never the plain text. */
  passwordHash: string;
  apiKey: ApiKey;
  method: "totp" | "sms";
  verificationId: string;
  expires: number;
};

/** The auth host's login answer, as far as Cam UI reads it. */
type LoginAnswer = {
  access_token?: unknown;
  refresh_token?: unknown;
  user_id?: unknown;
  mfa_options?: unknown;
  mfa_details?: unknown;
  sms_session_id?: unknown;
};

export type WyzeAuth = {
  login(fields: Record<string, string>): Promise<M.LoginResult>;
  verify(code: string): Promise<void>;
  logout(): Promise<void>;
  /** True while a sign-in waits for its code. */
  pending(): boolean;
};

export function createWyzeAuth(ctx: WyzeContext): WyzeAuth {
  let pending: Pending | null = null;
  // Sign-in, code and sign-out run one at a time, so a sign-out always has the last word.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };

  const live = (): Pending | null => {
    if (pending && ctx.clock() >= pending.expires) pending = null;
    return pending;
  };

  /** Stores the new session: tokens through the client, the rest in the section. Clears the last account's cameras. */
  const signedIn = async (answer: LoginAnswer, email: string, apiKey: ApiKey): Promise<void> => {
    const tokens = tokensOf(answer);
    if (!tokens) throw brandError("Wyze did not send a session. Try again.");
    // One write for the whole session, then the client adopts the tokens.
    await ctx.save({ tokens, keyId: apiKey.keyId, apiKey: apiKey.apiKey, account: email, since: new Date(ctx.clock()).toISOString(), cameras: undefined });
    await (await ctx.client()).setTokens(tokens);
  };

  return {
    pending: () => live() !== null,

    login: (fields) => serial(async (): Promise<M.LoginResult> => {
      const email = (fields.email ?? "").trim();
      const password = fields.password ?? "";
      const apiKey = { keyId: (fields.keyId ?? "").trim(), apiKey: fields.apiKey ?? "" };
      if (!email || !password || !apiKey.keyId || !apiKey.apiKey) {
        throw new BackendError("bad_params", "Wyze sign-in needs Email, Password, Key ID and API Key.", { brand: BRAND });
      }
      pending = null;
      const passwordHash = hashPassword(password);
      const client = await ctx.client();
      const answer = await signInCall(() => client.auth<LoginAnswer>({ path: AUTH_PATHS.login, body: { email, password: passwordHash }, apiKey }));

      const offered = offeredOf(answer);
      if (offered.length === 0) {
        await signedIn(answer, email, apiKey);
        return { state: "signed_in" };
      }

      // A second factor: TOTP when offered (nothing is sent), else ask Wyze to text the code.
      let verificationId: string | null;
      let method: Pending["method"];
      if (offered.includes("totp")) {
        method = "totp";
        verificationId = totpAppId(answer.mfa_details);
      } else {
        method = "sms";
        const userId = str(answer.user_id);
        const session = str(answer.sms_session_id);
        if (!userId || !session) throw brandError("Wyze asked for a code but did not say where to send it. Try again.");
        const sent = await signInCall(() =>
          client.auth<{ session_id?: unknown }>({ path: AUTH_PATHS.sendSmsCode, query: { mfaPhoneType: "Primary", sessionId: session, userId }, apiKey }),
        );
        verificationId = str(sent.session_id);
      }
      if (!verificationId) throw brandError("Wyze asked for a code but did not say how to check it. Try again.");
      pending = { email, passwordHash, apiKey, method, verificationId, expires: ctx.clock() + PENDING_MS };
      return { state: "needs_verification", hint: HINTS[method], offered: [method] };
    }),

    verify: (code) => serial(async () => {
      const p = live();
      if (!p) throw new BackendError("bad_params", "No Wyze sign-in is waiting for a code. Sign in again.", { brand: BRAND });
      const client = await ctx.client();
      let answer: LoginAnswer;
      try {
        answer = await signInCall(() =>
          client.auth<LoginAnswer>({
            path: AUTH_PATHS.login,
            body: { email: p.email, password: p.passwordHash, mfa_type: MFA[p.method], verification_id: p.verificationId, verification_code: code.trim() },
            apiKey: p.apiKey,
          }),
        );
      } catch (err) {
        // A wrong code or a rate limit: the person may try again. Anything else starts over.
        const again = err instanceof BackendError && (err.code === "rate_limited" || (err.detail?.brandCode !== undefined && AUTH_CODES.code.has(err.detail.brandCode)));
        if (!again && pending === p) pending = null;
        throw err;
      }
      if (pending === p) pending = null;
      await signedIn(answer, p.email, p.apiKey);
    }),

    logout: () =>
      serial(async () => {
        pending = null;
        await ctx.reset();
      }),
  };
}

/** A sign-in request; a rate limit gets sign-in.md's wording, keeping `retryAfterSec`. */
async function signInCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof BackendError && err.code === "rate_limited") {
      const sec = err.detail?.retryAfterSec ?? 60;
      throw new BackendError("rate_limited", `Wyze is limiting sign-in attempts. Try again in ${formatWait(sec)}.`, { ...err.detail, brand: BRAND, retryAfterSec: sec });
    }
    throw err;
  }
}

function tokensOf(answer: LoginAnswer): WyzeTokens | null {
  const access = str(answer.access_token);
  const refresh = str(answer.refresh_token);
  return access && refresh ? { accessToken: access, refreshToken: refresh } : null;
}

/** The second factors Wyze offers, in Cam UI's names. Empty when it signed in. */
function offeredOf(answer: LoginAnswer): ("totp" | "sms")[] {
  if (tokensOf(answer) || !Array.isArray(answer.mfa_options)) return [];
  const out: ("totp" | "sms")[] = [];
  if (answer.mfa_options.includes(MFA.totp)) out.push("totp");
  if (answer.mfa_options.includes(MFA.sms)) out.push("sms");
  return out;
}

function totpAppId(details: unknown): string | null {
  const apps = (details as { totp_apps?: unknown } | null)?.totp_apps;
  if (!Array.isArray(apps)) return null;
  return str((apps[0] as { app_id?: unknown } | undefined)?.app_id);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}
