/**
 * Error codes and the result envelope every surface gets back from
 * `engine.execute`. See docs/architecture/commands.md#results-and-error-codes.
 * Messages are short, plain English and safe to show: never a token, key,
 * `enr`, source URL, request header or raw response body.
 */

import type { BrandId, Capability } from "./model";

export const ERROR_CODES = [
  "unknown_command",
  "bad_params",
  "needs_confirm",
  "access_denied",
  "not_signed_in",
  "needs_verification",
  "not_supported",
  "camera_offline",
  "rate_limited",
  "brand_error",
  "stream_error",
  "network_error",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type ErrorDetail = {
  /** A checked switch value, or why no value can be confirmed. Never raw device data. */
  setting?:
    | { state: "conflict" | "mismatch"; actual: boolean }
    | { state: "unverified"; reason: "timeout" | "partial" | "read_failed" };
  /** The brand that answered or needs a session (not_signed_in, brand_error). */
  brand?: BrandId;
  /** The brand's own error code, as text. */
  brandCode?: string;
  /** HTTP status from the brand or the stream server. */
  status?: number;
  /** For rate_limited. */
  retryAfterSec?: number;
  /** stream_error: the stream path that failed. */
  path?: string;
  /** not_supported: the capability the camera lacks. */
  capability?: Capability;
  /** Ambiguous Ref. */
  matches?: { id: string; name: string }[];
  /** zod issues. */
  issues?: { path: string; message: string }[];
};

export type ExecuteError = { code: ErrorCode; message: string; detail?: ErrorDetail };

export type ExecuteResult<R = unknown> = { ok: true; result: R } | { ok: false; error: ExecuteError };

/** Codes a backend or the stream server client may throw. The engine adds the others itself. */
export type BackendErrorCode =
  | "bad_params"
  | "not_signed_in"
  | "needs_verification"
  | "not_supported"
  | "camera_offline"
  | "rate_limited"
  | "brand_error"
  | "stream_error"
  | "network_error";

/** Thrown by backends, brand clients and the stream server client. The engine maps it to a result. */
export class BackendError extends Error {
  readonly code: BackendErrorCode;
  readonly detail: ErrorDetail | undefined;

  constructor(code: BackendErrorCode, message: string, detail?: ErrorDetail) {
    super(message);
    this.name = "BackendError";
    this.code = code;
    this.detail = detail;
  }
}

/** Thrown by commands and the engine for any code, e.g. a Ref that matched nothing. */
export class CommandError extends Error {
  readonly code: ErrorCode;
  readonly detail: ErrorDetail | undefined;

  constructor(code: ErrorCode, message: string, detail?: ErrorDetail) {
    super(message);
    this.name = "CommandError";
    this.code = code;
    this.detail = detail;
  }
}

/** Message used when something unexpected was thrown; its text is never shown. */
export const UNEXPECTED_MESSAGE = "Something went wrong talking to the camera service.";

/** Maps anything thrown inside a command to a safe error. Unknown errors become `brand_error` with a fixed message. */
export function toExecuteError(err: unknown): ExecuteError {
  if (err instanceof BackendError || err instanceof CommandError) {
    return err.detail ? { code: err.code, message: err.message, detail: err.detail } : { code: err.code, message: err.message };
  }
  return { code: "brand_error", message: UNEXPECTED_MESSAGE };
}
