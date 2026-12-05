/**
 * Wyze failures mapped to the engine's codes. Every Wyze answer that is not a
 * success becomes `brand_error`, `rate_limited`, `not_signed_in` or
 * `network_error` (plus `bad_params` for a value Wyze refused), with a plain
 * message that never holds a token, key, password, header, URL or body.
 * The Wyze code goes in `detail.brandCode` so the backend can refine a
 * message (sign-in.md) without parsing text.
 *
 * Codes come from public open source clients and the fake. The read-only
 * capture (2026-12-05) confirmed only the success code ("1", a string); the
 * rest are still unconfirmed. See docs/wyze-api/endpoints.md.
 */

import { BackendError, type ErrorDetail } from "../../errors";

export const BRAND = "wyze";

/** App host envelope: success. Wyze sends it as a string or a number. */
export const OK_CODE = "1";
/** App host envelope: the access token expired or is not valid. Refresh once and replay. */
export const ACCESS_TOKEN_CODE = "2001";
/** App host envelope: the refresh token is not valid. */
export const REFRESH_TOKEN_CODE = "2002";
/**
 * App host envelope codes that mean "too many requests". Not confirmed yet:
 * Wyze is known to rate limit with HTTP 429 and the `X-RateLimit-*` headers;
 * this code is what the fake sends for an envelope-level limit (M3.11 checks).
 */
export const RATE_LIMIT_CODES: ReadonlySet<string> = new Set(["1015"]);
/** App host envelope: a parameter Wyze refused. */
export const PARAM_CODES: ReadonlySet<string> = new Set(["1001", "1004"]);
/** App host envelope: the device is not in this account or is gone. */
export const DEVICE_CODES: ReadonlySet<string> = new Set(["3001", "3002"]);

/**
 * Auth host `errorCode`s. Wrong password or unknown email, rejected Key ID or
 * API Key, a wrong second-factor code, and a locked account.
 */
export const AUTH_CODES = {
  credentials: new Set(["1000", "1001"]),
  apiKey: new Set(["1002", "1003", "2050"]),
  code: new Set(["1100", "1101"]),
  locked: new Set(["1006"]),
} as const;

export const MESSAGES = {
  credentials: "Wyze did not accept that email or password.",
  apiKey: "Wyze did not accept this API key. Check it in the developer console, or make a new one.",
  code: "That code is not right. Check it and try again.",
  locked: "Wyze has locked this account for now. Try again later, or sign in to the Wyze app.",
  signInRefused: "Wyze did not accept the sign-in. Check the details and try again.",
  sessionEnded: "Your Wyze session has ended. Sign in again.",
  notSignedIn: "Not signed in to Wyze.",
  unreadable: "Wyze sent a response Cam UI could not read.",
  tooLarge: "Wyze sent a response that is too large.",
  offline: "Could not reach Wyze. Check your internet connection.",
  device: "Wyze does not know this camera any more. Re-import your cameras.",
  param: "Wyze refused a value in the request.",
} as const;

export function rateLimited(retryAfterSec: number, extra: ErrorDetail = {}): BackendError {
  const sec = Math.max(1, Math.ceil(retryAfterSec));
  return new BackendError("rate_limited", `Wyze is limiting requests. Try again in ${formatWait(sec)}.`, { brand: BRAND, ...extra, retryAfterSec: sec });
}

export function networkError(timeoutMs?: number): BackendError {
  const message = timeoutMs ? `Wyze did not answer within ${Math.max(1, Math.round(timeoutMs / 1000))} s.` : MESSAGES.offline;
  return new BackendError("network_error", message, { brand: BRAND });
}

export function notSignedIn(message: string = MESSAGES.notSignedIn, extra: ErrorDetail = {}): BackendError {
  return new BackendError("not_signed_in", message, { brand: BRAND, ...extra });
}

export function brandError(message: string, extra: ErrorDetail = {}): BackendError {
  return new BackendError("brand_error", message, { brand: BRAND, ...extra });
}

/** "45s", "5m", "1h 5m": the wait in sign-in.md's words. */
export function formatWait(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const min = Math.ceil(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** Maps a failed app host answer (HTTP status and envelope code). Not used for 2001, which the client refreshes. */
export function mapAppError(status: number, code: string | null): BackendError {
  const detail: ErrorDetail = { status, ...(code ? { brandCode: code } : {}) };
  if (code === ACCESS_TOKEN_CODE || code === REFRESH_TOKEN_CODE || status === 401) return notSignedIn(MESSAGES.sessionEnded, detail);
  if (code && PARAM_CODES.has(code)) return brandError(MESSAGES.param, detail);
  if (code && DEVICE_CODES.has(code)) return brandError(MESSAGES.device, detail);
  if (status >= 500) return brandError(`Wyze had a problem (${status}). Try again in a moment.`, detail);
  if (code && code !== OK_CODE) return brandError(`Wyze refused the request (code ${safeCode(code)}).`, detail);
  return brandError(`Wyze answered ${status}.`, detail);
}

/** Maps a failed auth host answer (sign-in, second factor). A sign-in failure is never `not_signed_in`. */
export function mapAuthError(status: number, code: string | null): BackendError {
  const detail: ErrorDetail = { status, ...(code ? { brandCode: code } : {}) };
  if (code && AUTH_CODES.credentials.has(code)) return brandError(MESSAGES.credentials, detail);
  if (code && AUTH_CODES.apiKey.has(code)) return brandError(MESSAGES.apiKey, detail);
  if (code && AUTH_CODES.code.has(code)) return brandError(MESSAGES.code, detail);
  if (code && AUTH_CODES.locked.has(code)) return brandError(MESSAGES.locked, detail);
  if (status >= 500) return brandError(`Wyze had a problem signing in (${status}). Try again in a moment.`, detail);
  return brandError(MESSAGES.signInRefused, detail);
}

/** A Wyze code is shown only when it looks like one (digits), so a body can never leak through it. */
export function safeCode(code: unknown): string {
  const text = String(code ?? "");
  return /^-?\d{1,8}$/.test(text) ? text : "unknown";
}
