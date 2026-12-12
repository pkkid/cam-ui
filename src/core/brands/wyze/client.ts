/**
 * WyzeClient: the only code in Cam UI that sends requests to Wyze. It builds
 * app-like requests for the three hosts (auth, app and app-core), adds the access
 * token and the app's common fields (or, on app-core, signs the request:
 * signing.ts), unwraps Wyze's `{ code, msg, data }`
 * envelope, refreshes the token once on code 2001 and replays (single
 * flight), applies the rate limiter, retries `query` requests only, and maps
 * every failure to a BackendError (errors.ts).
 *
 * It holds the tokens in memory and hands every change to `onTokens`, so
 * the backend can keep them in the brand's SecretStore section. It never
 * stores anything itself and never sees the password in plain text (the
 * backend hashes it with `hashPassword`). No token, key, password, header,
 * URL query or body reaches a return value other than `login`'s, an error or
 * a log entry. See docs/architecture/wyze-client.md.
 */

import { createHash, randomUUID } from "node:crypto";

import { BackendError } from "../../errors";
import {
  ACCESS_TOKEN_CODE,
  brandError,
  MESSAGES,
  mapAppError,
  mapAuthError,
  networkError,
  notSignedIn,
  OK_CODE,
  RATE_LIMIT_CODES,
  rateLimited,
  safeCode,
} from "./errors";
import { RateLimiter, resetFromHeaders } from "./limiter";
import { signRequest } from "./signing";

// ---------------------------------------------------------------------------
// Hosts and app identity

export type WyzeHosts = {
  /** Sign-in and the second factor. */
  auth: string;
  /** Device list, properties, actions, P2P info, token refresh. */
  app: string;
  /** Newer endpoints (events): signed requests, the token in a header. */
  appCore: string;
};

/** Wyze's hosts (docs/wyze-api/endpoints.md). Tests and `pnpm dev:fake` pass the fake's origin instead. */
export const WYZE_HOSTS: WyzeHosts = {
  auth: "https://auth-prod.api.wyze.com",
  app: "https://api.wyzecam.com",
  appCore: "https://app-core.cloud.wyze.com",
};

/**
 * What the client tells Wyze it is: the Wyze app's identifiers, as public
 * open source clients send them. All of it is configurable (settings.json
 * later) in case Wyze starts refusing an old version.
 */
export type WyzeAppIdentity = {
  userAgent: string;
  appName: string;
  appVersion: string;
  /** "sc" and "sv" in every app host body, except the paths in `SC_SV_BY_PATH`. */
  sc: string;
  sv: string;
  /** A random id per install; the backend keeps it with the tokens. */
  phoneId: string;
};

export const DEFAULT_APP_VERSION = "2.50.6.9";
export const DEFAULT_IDENTITY: Omit<WyzeAppIdentity, "phoneId"> = {
  userAgent: `Wyze/${DEFAULT_APP_VERSION} (iPhone; iOS 18.5; Scale/3.00)`,
  appName: "com.hualai.WyzeCam",
  appVersion: DEFAULT_APP_VERSION,
  sc: "9f275790cab94a72bd206c8876429f3c",
  sv: "9d74946e652647e9b6c9d59326aef104",
};

/**
 * Paths that take their own "sc" and "sv". The default pair answered
 * `get_object_list` and this one `get_device_Info` in the read-only capture
 * (2026-12-05), both as go2rtc v1.10.0 and public clients send them.
 */
export const SC_SV_BY_PATH: Readonly<Record<string, { sc: string; sv: string }>> = {
  "/app/v2/device/get_device_Info": { sc: "01dd431d098546f9baf5233724fa2ee2", sv: "0bc2c3bedf6c4be688754c9ad42bbf2e" },
};

export const DEFAULT_TIMEOUT_MS = 20_000;
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
/** Backoff before the first and second retry of a query (network error or 5xx). */
export const RETRY_BACKOFF_MS = [1_000, 4_000] as const;
/** Pause after a 429 that names no reset time. */
export const DEFAULT_RESET_MS = 60_000;

/** The password as Wyze's apps send it: MD5 applied three times, hex. */
export function hashPassword(password: string): string {
  let out = password;
  for (let i = 0; i < 3; i++) out = createHash("md5").update(out, "utf8").digest("hex");
  return out;
}

// ---------------------------------------------------------------------------
// Types

export type WyzeTokens = { accessToken: string; refreshToken: string };

/** Only queries are retried; writes go one at a time. */
export type RequestEffect = "query" | "write";

export type AppRequest = {
  /** Path on the host, e.g. "/app/v2/home_page/get_object_list". */
  path: string;
  /**
   * Default: app (common fields and the token in the body). appCore signs the
   * request instead (signing.ts). Both share the limiter, refresh and errors.
   */
  host?: "app" | "appCore";
  /** Request fields; the client adds the common ones and the access token. */
  body?: Record<string, unknown>;
  /** Default: write. Reads say "query" so they may be retried. */
  effect?: RequestEffect;
};

export type AuthRequest = {
  /** Path on the auth host, e.g. "/api/user/login". */
  path: string;
  body?: Record<string, unknown>;
  /** The user's developer API key, sent as the `keyid` and `apikey` headers. */
  apiKey?: { keyId: string; apiKey: string };
  /** Query parameters (the SMS code request takes them there). */
  query?: Record<string, string>;
};

/** One line per HTTP attempt. Never a token, key, header, query or body. */
export type RequestLogEntry = {
  host: "auth" | "app" | "appCore";
  path: string;
  status: number | null;
  /** Wyze's code, digits only. */
  brandCode: string | null;
  ms: number;
  outcome: "ok" | "retry" | "refresh" | "error";
  code?: BackendError["code"];
  message?: string;
};

export type WyzeClientOptions = {
  /** HTTP. Tests pass the fake's; nothing else calls fetch. */
  fetch?: typeof fetch;
  /** Epoch ms. */
  clock?: () => number;
  /** Default: WYZE_HOSTS. */
  hosts?: Partial<WyzeHosts>;
  identity?: Partial<WyzeAppIdentity>;
  limiter?: RateLimiter;
  timeoutMs?: number;
  /** Waits between query retries; tests pass [0, 0]. */
  retryBackoffMs?: readonly number[];
  /** Tokens to start with (loaded by the backend). */
  tokens?: WyzeTokens | null;
  /** Called with every new token pair, and null when the session ends. */
  onTokens?: (tokens: WyzeTokens | null) => void | Promise<void>;
  onLog?: (entry: RequestLogEntry) => void;
};

type Envelope = { code?: unknown; msg?: unknown; message?: unknown; data?: unknown };

type Answer = {
  status: number;
  json: unknown;
  headers: Headers;
  /** Set when Wyze said to slow down (HTTP 429 or its rate-limit code): the pause already applied, in ms. */
  limitedMs: number | null;
};

// ---------------------------------------------------------------------------
// Client

export class WyzeClient {
  readonly hosts: WyzeHosts;
  readonly identity: WyzeAppIdentity;
  readonly limiter: RateLimiter;
  private readonly fetchFn: typeof fetch;
  private readonly clock: () => number;
  private readonly timeoutMs: number;
  private readonly backoff: readonly number[];
  private readonly onTokens: WyzeClientOptions["onTokens"];
  private readonly onLog: WyzeClientOptions["onLog"];

  private tokens: WyzeTokens | null;
  /** The refresh in flight and the session it belongs to. */
  private refreshing: { session: number; promise: Promise<void> } | null = null;
  /** Bumped by every sign-in and sign-out (not by a refresh): a request never outlives its session. */
  private session = 0;

  constructor(options: WyzeClientOptions = {}) {
    this.hosts = {
      auth: checkHost(options.hosts?.auth ?? WYZE_HOSTS.auth),
      app: checkHost(options.hosts?.app ?? WYZE_HOSTS.app),
      appCore: checkHost(options.hosts?.appCore ?? WYZE_HOSTS.appCore),
    };
    this.identity = { ...DEFAULT_IDENTITY, phoneId: randomUUID(), ...stripUndefined(options.identity ?? {}) };
    this.fetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.clock = options.clock ?? (() => Date.now());
    this.limiter = options.limiter ?? new RateLimiter({ clock: this.clock });
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.backoff = options.retryBackoffMs ?? RETRY_BACKOFF_MS;
    this.tokens = options.tokens ?? null;
    this.onTokens = options.onTokens;
    this.onLog = options.onLog;
  }

  /** True while the client holds a token pair. */
  get signedIn(): boolean {
    return this.tokens !== null;
  }

  /** Adopts tokens (after sign-in, or loaded from the SecretStore). null signs out locally. */
  async setTokens(tokens: WyzeTokens | null): Promise<void> {
    this.session++;
    await this.adopt(tokens);
  }

  /** Same session, new tokens (a refresh). */
  private async adopt(tokens: WyzeTokens | null): Promise<void> {
    this.tokens = tokens;
    await this.onTokens?.(tokens);
  }

  /**
   * One request to the auth host (sign-in, second factor). Never retried,
   * never refreshed: a failed sign-in is the person's to retry. Answers the
   * raw JSON for the backend to read; it holds the new tokens, so the backend
   * passes them straight to `setTokens` and returns none of it.
   */
  async auth<T = unknown>(req: AuthRequest): Promise<T> {
    const url = new URL(req.path, this.hosts.auth);
    for (const [k, v] of Object.entries(req.query ?? {})) url.searchParams.set(k, v);
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json", "User-Agent": this.identity.userAgent };
    if (req.apiKey) {
      headers.keyid = req.apiKey.keyId;
      headers.apikey = req.apiKey.apiKey;
    }
    const started = this.clock();
    const log = (status: number | null, code: string | null, outcome: RequestLogEntry["outcome"], err?: unknown) =>
      this.log("auth", req.path, status, code, started, outcome, err);

    return this.limiter.serial(async () => {
      let answer: Answer;
      try {
        answer = await this.send(url, headers, JSON.stringify(req.body ?? {}));
      } catch (err) {
        log(null, null, "error", err);
        throw err;
      }
      const obj = asObject(answer.json);
      const code = obj ? codeOf(obj.errorCode ?? obj.code) : null;
      if (answer.limitedMs !== null) {
        const err = this.limited(answer, code);
        log(answer.status, code, "error", err);
        throw err;
      }
      if (!isOk(answer.status) || (code !== null && code !== "0" && code !== OK_CODE && !hasToken(obj))) {
        const err = mapAuthError(answer.status, code);
        log(answer.status, code, "error", err);
        throw err;
      }
      if (!obj) {
        const err = brandError(MESSAGES.unreadable, { status: answer.status });
        log(answer.status, null, "error", err);
        throw err;
      }
      log(answer.status, code, "ok");
      return obj as T;
    });
  }

  /**
   * One request to the app host (or app-core, `req.host`) with the session:
   * common fields and the access token added (app-core: signed), the envelope
   * unwrapped to its `data`. On code 2001 it refreshes once (shared by every
   * request waiting on it) and replays, signed again with the new token.
   */
  async app<T = unknown>(req: AppRequest): Promise<T> {
    const effect = req.effect ?? "write";
    // Bind before waiting behind another write, including a sign-in.
    const session = this.session;
    const run = () => this.appWithRetries<T>(req, effect, session);
    return effect === "write" ? this.limiter.serial(run) : run();
  }

  /** Forgets the tokens locally. Wyze has no sign-out call the apps rely on. */
  async logout(): Promise<void> {
    await this.setTokens(null);
  }

  // -------------------------------------------------------------------------
  // Pipeline

  private async appWithRetries<T>(req: AppRequest, effect: RequestEffect, session: number): Promise<T> {
    let retries = 0;
    let refreshed = false;
    const host = req.host ?? "app";
    for (;;) {
      // Signed out or in again since this request started: never replay it under another session.
      if (this.session !== session) throw notSignedIn(MESSAGES.sessionEnded);
      const tokens = this.tokens;
      if (!tokens) throw notSignedIn();
      const started = this.clock();
      const log = (status: number | null, code: string | null, outcome: RequestLogEntry["outcome"], err?: unknown) =>
        this.log(host, req.path, status, code, started, outcome, err);

      let answer: Answer;
      try {
        const out = this.build(host, req, tokens.accessToken);
        answer = await this.send(new URL(req.path, this.hosts[host]), out.headers, out.body, session);
      } catch (err) {
        const canRetry = effect === "query" && retries < this.backoff.length && err instanceof BackendError && err.code === "network_error";
        log(null, null, canRetry ? "retry" : "error", err);
        if (!canRetry) throw err;
        await sleep(this.backoff[retries++] ?? 0);
        continue;
      }

      // An answer that comes back after a sign-out or a new sign-in belongs to a session that is gone.
      if (this.session !== session) throw notSignedIn(MESSAGES.sessionEnded);

      const env = asObject(answer.json) as Envelope | null;
      const code = env ? codeOf(env.code) : null;

      if (answer.limitedMs !== null) {
        const err = this.limited(answer, code);
        log(answer.status, code, "error", err);
        throw err;
      }

      if (code === ACCESS_TOKEN_CODE && !refreshed) {
        log(answer.status, code, "refresh");
        refreshed = true;
        await this.refresh(tokens);
        continue;
      }

      if (effect === "query" && answer.status >= 500 && retries < this.backoff.length) {
        log(answer.status, code, "retry");
        await sleep(this.backoff[retries++] ?? 0);
        continue;
      }

      if (isOk(answer.status) && code === OK_CODE) {
        log(answer.status, code, "ok");
        return (env?.data ?? null) as T;
      }

      if (isOk(answer.status) && !env) {
        const err = brandError(MESSAGES.unreadable, { status: answer.status });
        log(answer.status, null, "error", err);
        throw err;
      }

      const err = mapAppError(answer.status, code);
      log(answer.status, code, "error", err);
      if (err.code === "not_signed_in") await this.endSession(tokens);
      throw err;
    }
  }

  /** Single flight: concurrent 2001s share one refresh; a request whose token was already replaced just replays. */
  private refresh(used: WyzeTokens): Promise<void> {
    if (this.refreshing?.session === this.session) return this.refreshing.promise;
    if (this.tokens !== used) return this.tokens ? Promise.resolve() : Promise.reject(notSignedIn(MESSAGES.sessionEnded));
    const flight = {
      session: this.session,
      promise: this.runRefresh(used).finally(() => {
        if (this.refreshing === flight) this.refreshing = null;
      }),
    };
    this.refreshing = flight;
    return flight.promise;
  }

  private async runRefresh(used: WyzeTokens): Promise<void> {
    const path = "/app/user/refresh_token";
    const started = this.clock();
    let answer: Answer;
    try {
      answer = await this.send(
        new URL(path, this.hosts.app),
        this.appHeaders(),
        JSON.stringify({ ...this.appBody(path, {}, ""), access_token: undefined, refresh_token: used.refreshToken }),
        this.session,
      );
    } catch (err) {
      this.log("app", path, null, null, started, "error", err);
      throw err;
    }
    const env = asObject(answer.json) as Envelope | null;
    const code = env ? codeOf(env.code) : null;
    if (answer.limitedMs !== null) {
      const err = this.limited(answer, code);
      this.log("app", path, answer.status, code, started, "error", err);
      throw err;
    }
    const data = asObject(env?.data);
    const access = typeof data?.access_token === "string" ? data.access_token : null;
    const refresh = typeof data?.refresh_token === "string" ? data.refresh_token : used.refreshToken;
    if (!isOk(answer.status) || code !== OK_CODE || !access) {
      const err = notSignedIn(MESSAGES.sessionEnded, { status: answer.status, ...(code ? { brandCode: code } : {}) });
      this.log("app", path, answer.status, code, started, "error", err);
      await this.endSession(used);
      throw err;
    }
    this.log("app", path, answer.status, code, started, "ok");
    // Signed out or signed in again meanwhile: this pair belongs to a session that is gone.
    if (this.tokens !== used) return;
    await this.adopt({ accessToken: access, refreshToken: refresh });
  }

  /** Ends the session that `used` belongs to; a newer session (signed in again meanwhile) is kept. */
  private async endSession(used: WyzeTokens): Promise<void> {
    if (this.tokens === null || this.tokens !== used) return;
    await this.setTokens(null);
  }

  /** One HTTP attempt: limiter slot, session guard, timeout, size cap, JSON. */
  private async send(url: URL, headers: Record<string, string>, body: string, session?: number): Promise<Answer> {
    const release = await this.limiter.acquire();
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    try {
      // The limiter may have waited through a logout. Never dispatch that request.
      if (session !== undefined && session !== this.session) throw notSignedIn(MESSAGES.sessionEnded);
      let response: Response;
      try {
        response = await this.fetchFn(url.href, { method: "POST", headers, body, redirect: "error", signal: controller.signal });
      } catch {
        throw networkError(timedOut ? this.timeoutMs : undefined);
      }
      let text: string;
      try {
        text = await readBody(response);
      } catch (err) {
        if (err instanceof BackendError) throw err;
        throw networkError(timedOut ? this.timeoutMs : undefined);
      }
      let json: unknown = null;
      if (text.trim()) {
        try {
          json = JSON.parse(text);
        } catch {
          if (isOk(response.status)) throw brandError(MESSAGES.unreadable, { status: response.status });
        }
      }
      const answer: Answer = { status: response.status, json, headers: response.headers, limitedMs: null };
      // Pause before the slot is released, so no queued request reaches Wyze inside the reset window.
      if (isRateLimit(answer)) {
        answer.limitedMs = resetFromHeaders(answer.headers, this.clock()) ?? DEFAULT_RESET_MS;
        this.limiter.pause(answer.limitedMs);
      } else if (isOk(answer.status)) {
        this.noteRemaining(answer.headers);
      }
      return answer;
    } finally {
      clearTimeout(timer);
      release();
    }
  }

  /** Headers and body of one attempt; app-core signs each attempt afresh (new nonce, maybe a new token). */
  private build(host: "app" | "appCore", req: AppRequest, accessToken: string): { headers: Record<string, string>; body: string } {
    if (host === "app") return { headers: this.appHeaders(), body: JSON.stringify(this.appBody(req.path, req.body, accessToken)) };
    const signed = signRequest({ body: req.body ?? {}, accessToken, nonce: this.clock(), appVersion: this.identity.appVersion, phoneId: this.identity.phoneId });
    return { headers: { "Content-Type": "application/json", Accept: "application/json", ...signed.headers }, body: signed.body };
  }

  private appHeaders(): Record<string, string> {
    return { "Content-Type": "application/json", Accept: "application/json", "User-Agent": this.identity.userAgent };
  }

  /** The fields every app host request carries. */
  private appBody(path: string, body: Record<string, unknown> | undefined, accessToken: string): Record<string, unknown> {
    const id = this.identity;
    const pair = SC_SV_BY_PATH[path] ?? id;
    return {
      ...body,
      app_name: id.appName,
      app_ver: `${id.appName}___${id.appVersion}`,
      app_version: id.appVersion,
      phone_id: id.phoneId,
      phone_system_type: 1,
      sc: pair.sc,
      sv: pair.sv,
      ts: this.clock(),
      access_token: accessToken,
    };
  }

  /** The error for a rate limit answer; `send` already paused the limiter. */
  private limited(answer: Answer, code: string | null): BackendError {
    return rateLimited((answer.limitedMs ?? DEFAULT_RESET_MS) / 1000, { status: answer.status, ...(code ? { brandCode: code } : {}) });
  }

  /** Wyze counts down `X-RateLimit-Remaining`; at 0 it pauses until `X-RateLimit-Reset-By`. */
  private noteRemaining(headers: Headers): void {
    const remaining = headers.get("x-ratelimit-remaining");
    if (remaining === null || Number(remaining) > 0) return;
    const waitMs = resetFromHeaders(headers, this.clock());
    if (waitMs) this.limiter.pause(waitMs);
  }

  private log(
    host: RequestLogEntry["host"],
    path: string,
    status: number | null,
    code: string | null,
    started: number,
    outcome: RequestLogEntry["outcome"],
    err?: unknown,
  ): void {
    if (!this.onLog) return;
    const entry: RequestLogEntry = { host, path, status, brandCode: code, ms: this.clock() - started, outcome };
    if (err instanceof BackendError) {
      entry.code = err.code;
      entry.message = err.message;
    }
    this.onLog(entry);
  }
}

// ---------------------------------------------------------------------------
// Helpers

function isOk(status: number): boolean {
  return status >= 200 && status < 300;
}

function isRateLimit(answer: Answer): boolean {
  if (answer.status === 429) return true;
  const obj = asObject(answer.json);
  return !!obj && [obj.code, obj.errorCode].some((v) => {
    const code = codeOf(v);
    return code !== null && RATE_LIMIT_CODES.has(code);
  });
}

function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Wyze's code as digits only, or null. */
function codeOf(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const code = safeCode(v);
  return code === "unknown" ? null : code;
}

/** A sign-in answer that carries a token or a second-factor offer is a success, whatever its code says. */
function hasToken(obj: Record<string, unknown> | null): boolean {
  return !!obj && (typeof obj.access_token === "string" || Array.isArray(obj.mfa_options));
}

function checkHost(origin: string): string {
  const url = new URL(origin);
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new Error("Wyze hosts must be https (or a loopback fake).");
  return url.origin;
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

async function readBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw brandError(MESSAGES.tooLarge);
  }
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw brandError(MESSAGES.tooLarge);
  return text;
}

