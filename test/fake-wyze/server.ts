/**
 * A stateful Node stand-in for the Wyze cloud, for tests and `pnpm dev:fake`.
 * It answers every endpoint Cam UI uses on one loopback origin, which serves
 * as the auth host, the app host and the app-core host:
 *
 *   POST /api/user/login                    sign-in, with or without a second factor
 *   POST /user/login/sendSmsCode            sends the SMS code (counted, never sent)
 *   POST /app/user/refresh_token            new token pair from the refresh token
 *   POST /app/user/get_user_info            the account's email, name and Cam Plus (placeholder field)
 *   POST /app/v2/home_page/get_object_list  every device in the account
 *   POST /app/v2/device/get_device_Info     one device's details, P2P keys and properties
 *   POST /app/v2/device/get_iotc_info       the gateway error Wyze answered in the capture
 *   POST /app/v2/device/set_property        sets one property (`pid`, `pvalue`) of a device
 *   POST /app/v2/auto/run_action            power, restart and siren actions
 *   POST /app/v4/device/get_event_list      app-core: events, signed (signature2 checked), paged
 *   POST /app/v4/camera/get-streams         app-core: WebRTC (KVS) stream info, signed, a loopback signaling URL
 *   GET  /media/<file>?sig=...              an event's invented thumbnail or clip (the URL the list gives)
 *
 * Keys and types follow the read-only capture in test/fixtures/wyze/
 * (`wyze-shapes.test.ts` compares them); see README.md for the controls
 * tests use (expired tokens, rate limits, failures).
 *
 * In tests: `const wyze = await startFakeWyze()`, then pass `wyze.hosts` to
 * the client and `await wyze.close()` after. Standalone (dev only):
 *
 *   node test/fake-wyze/server.ts [--port 0] [--parent-pid <pid>]
 *
 * prints one JSON line, `{"event":"ready","origin":"http://127.0.0.1:<port>"}`,
 * and exits when the parent pid disappears or on SIGTERM. `--signaling-origin
 * <ws://127.0.0.1:port>` and `--unreachable` set the options of those names
 * (`pnpm dev:fake` passes both, with the fake KVS peer's origin).
 *
 * Paths (M6.12): `signalingOrigin` points `get-streams` at the fake KVS peer
 * (streamd/cmd/fake-kvs), and `unreachable` makes one camera
 * (`UNREACHABLE_MAC`, Kitchen) fail every TUTK dial: its IP is a loopback
 * UDP port where a "camera" answers discovery and then nothing, so streamd's
 * session times out (`timeout`) without the LAN search a camera that never
 * answered would start. A fake never broadcasts on the LAN.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { createFakeSettings } from "./settings";
import type { FakeAccount, FakeDevice, FakeEvent, FakeProperties } from "./fixtures";

// Loaded at run time so the file also runs under plain node (type stripping needs the extension).
type Fixtures = {
  ACCOUNTS: readonly FakeAccount[];
  DEVICES: readonly FakeDevice[];
  iotcInfo: (d: FakeDevice) => { p2p_id: string; enr: string; ip: string | null; dtls: number };
  properties: (d: FakeDevice) => FakeProperties;
  events: (d: FakeDevice, now: number) => FakeEvent[];
  FAKE_MEDIA: { jpg: Uint8Array; mp4: Uint8Array };
  UNREACHABLE_MAC: string;
};
const loadFixtures = (): Promise<Fixtures> => import(new URL("./fixtures.ts", import.meta.url).href) as Promise<Fixtures>;

export const PATHS = {
  login: "/api/user/login",
  sendSmsCode: "/user/login/sendSmsCode",
  refresh: "/app/user/refresh_token",
  objectList: "/app/v2/home_page/get_object_list",
  deviceInfo: "/app/v2/device/get_device_Info",
  iotcInfo: "/app/v2/device/get_iotc_info",
  userInfo: "/app/user/get_user_info",
  setProperty: "/app/v2/device/set_property",
  runAction: "/app/v2/auto/run_action",
  /** On the app-core host: a signed request. */
  eventList: "/app/v4/device/get_event_list",
  /** On the app-core host: a signed request. */
  getStreams: "/app/v4/camera/get-streams",
  /** The fake's own media host: event thumbnails and clips (Wyze's are a CDN). */
  media: "/media/",
} as const;

/** Paths on the app-core host: the token comes in a header and every request must carry a good signature. */
export const SIGNED_PATHS: ReadonlySet<string> = new Set([PATHS.eventList, PATHS.getStreams]);

/** How long the fake's signaling URLs last (`X-Amz-Expires`), as captured (2026-12-10). */
export const FAKE_STREAM_TTL_SEC = 1800;

/** The Wyze app's public signing id and secret, as public clients ship them (written separately from the client's signing.ts on purpose). */
export const FAKE_SIGNING = { appId: "9319141212m2ik", secret: "wyze_app_secret_key_132" } as const;

/** Codes the fake answers with; errors.ts maps the same ones. */
export const FAKE_CODES = {
  ok: "1",
  param: "1001",
  accessToken: "2001",
  refreshToken: "2002",
  device: "3001",
  rateLimit: "1015",
  authCredentials: "1000",
  authApiKey: "1003",
  authCode: "1100",
  /** A missing or wrong signature on app-core. Wyze's real answer is not captured; a placeholder. */
  signature: "1005",
} as const;

export type FakeRateLimit = {
  /** http: HTTP 429; code: HTTP 200 with Wyze's rate-limit code; both carry `X-RateLimit-Reset-By`. */
  kind: "http" | "code";
  resetSec: number;
  /** How the reset is sent. Default reset-by. */
  header?: "reset-by" | "retry-after" | "none";
  /** Only for this path; default every path. */
  path?: string;
  /** Requests it answers. Default 1. */
  times?: number;
};

/** An answer refusing a request with Wyze's envelope and this code (HTTP 200). */
export type FakeRefusal = {
  code: string;
  path?: string;
  times?: number;
};

export type FakeFailure = {
  /** 500: HTTP 500; drop: the socket closes with no answer; garbage: HTTP 200 that is not JSON. */
  kind: "500" | "drop" | "garbage";
  path?: string;
  times?: number;
};

/** One request as the fake saw it. Tests read it to prove what the client sent. */
export type FakeRequest = {
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

export type FakeWyzeOptions = {
  /** Default: fixtures.ts. */
  accounts?: readonly FakeAccount[];
  devices?: readonly FakeDevice[];
  /** A shared camera with no permission to change settings or run actions. */
  readOnlyCamera?: string;
  /** Requests per window before the fake answers 429 by itself. Default 300. */
  budget?: number;
  /** Default 60 000. */
  budgetWindowMs?: number;
  /** Default 0 (ephemeral). */
  port?: number;
  /** Epoch ms for rate-limit windows and reset times; tests pass the client's clock. */
  clock?: () => number;
  /**
   * Where `get-streams` points signaling: a loopback `ws://` origin (the fake
   * KVS peer). Default: this fake's own origin as `ws://`, which serves no
   * websocket, so a dial there fails.
   */
  signalingOrigin?: string;
  /**
   * Makes `UNREACHABLE_MAC` unreachable on TUTK: its IP (list and
   * `get_device_Info`) becomes `127.0.0.1:<port>` of a UDP socket that answers
   * discovery and nothing after, so every dial times out. Default false.
   */
  unreachable?: boolean;
};

export type FakeWyze = {
  origin: string;
  /**
   * Epoch ms the fake's events are dated from: its clock at start, fixed for
   * the fake's life, so every list answers the same events (and ids).
   */
  eventsAt: number;
  /** Pass to the client: every host is the fake's origin. */
  hosts: { auth: string; app: string; appCore: string };
  requests: FakeRequest[];
  /** Requests to `path` so far. */
  count(path: string, mac?: string, pid?: string): number;
  settings: ReturnType<typeof createFakeSettings>["controls"];
  /** SMS codes the fake "sent". */
  smsSent: number;
  /** Every token the fake has issued, for tests that scan output for secrets. */
  issued: string[];
  /** Every access token issued so far answers 2001 from now on. */
  expireAccessTokens(): void;
  /** Every refresh token issued so far is refused from now on. */
  revokeRefreshTokens(): void;
  rateLimit(limit: FakeRateLimit): void;
  failNext(failure: FakeFailure): void;
  /** The next matching request gets Wyze's envelope with `code` (a refused write). */
  refuseNext(refusal: FakeRefusal): void;
  /** One device's current properties (as `set_property` and `run_action` left them). */
  propertiesOf(mac: string): Record<string, string>;
  /** `run_action` keys each device took, by MAC, in order. */
  actions: Record<string, string[]>;
  /**
   * Every media URL handed out so far answers 403 from now on, as an expired
   * Wyze link does; with `status`, the next `times` media requests answer it
   * instead (a refused link), whatever their URL.
   */
  expireMedia(refuse?: { status: number; times?: number }): void;
  /** Media requests so far (paths only). */
  mediaServed: string[];
  /** Delays refresh answers, so tests can line up concurrent requests. */
  refreshDelayMs: number;
  /** The device list of an account, mutable (rename, go offline). */
  devicesOf(email: string): FakeDevice[];
  /** `X-Amz-Expires` for the next `get-streams` answers, one per answer; then `FAKE_STREAM_TTL_SEC`. */
  streamTtlSec: number[];
  /** With `unreachable`: the camera's MAC and its loopback `ip:port`; else null. */
  unreachable: { mac: string; address: string } | null;
  /** Discovery packets the unreachable camera answered. */
  discoveries: number;
  close(): Promise<void>;
};

if (import.meta.main) void main();

export async function startFakeWyze(options: FakeWyzeOptions = {}): Promise<FakeWyze> {
  const { signalingOrigin, readOnlyCamera } = options;
  if (signalingOrigin !== undefined && !/^ws:\/\/127\.0\.0\.1:\d+$/.test(signalingOrigin)) {
    throw new Error("signalingOrigin must be ws://127.0.0.1:<port>");
  }
  const fx = await loadFixtures();
  const settingsModule: typeof import("./settings") = await import(new URL("./settings.ts", import.meta.url).href);
  const accounts = structuredClone(options.accounts ?? fx.ACCOUNTS);
  const allDevices = new Map((options.devices ?? fx.DEVICES).map((d) => [d.mac, structuredClone(d)]));
  const budget = options.budget ?? 300;
  const budgetWindowMs = options.budgetWindowMs ?? 60_000;
  const clock = options.clock ?? (() => Date.now());

  const access = new Map<string, { userId: string; expired: boolean }>();
  const refresh = new Map<string, { userId: string; revoked: boolean }>();
  const smsSessions = new Map<string, string>();
  const limits: (FakeRateLimit & { left: number })[] = [];
  const failures: (FakeFailure & { left: number })[] = [];
  const refusals: (FakeRefusal & { left: number })[] = [];
  const settings = settingsModule.createFakeSettings(allDevices, fx.properties);
  const propsOf = settings.current;
  // Media URLs carry this; expireMedia() replaces it so earlier URLs are refused.
  let mediaSig = randomBytes(12).toString("hex");
  const mediaRefusals: { status: number; left: number }[] = [];
  let windowStart = clock();
  let used = 0;
  // Events are dated once: the client's event id holds the event time, so dating them per request would change every id.
  const eventsAt = clock();

  const byUser = (userId: string) => accounts.find((a) => a.userId === userId);
  const devicesOf = (a: FakeAccount): FakeDevice[] => a.devices.map((mac) => allDevices.get(mac)).filter((d): d is FakeDevice => !!d);

  const fake: FakeWyze = {
    origin: "",
    eventsAt,
    hosts: { auth: "", app: "", appCore: "" },
    requests: [],
    count: (path, mac, pid) => fake.requests.filter(({ path: route, body }) =>
      route === path && (mac === undefined || (body.device_mac ?? body.instance_id) === mac) && (pid === undefined || body.pid === pid),
    ).length,
    settings: settings.controls,
    smsSent: 0,
    issued: [],
    expireAccessTokens: () => {
      for (const s of access.values()) s.expired = true;
    },
    revokeRefreshTokens: () => {
      for (const s of refresh.values()) s.revoked = true;
    },
    rateLimit: (limit) => limits.push({ ...limit, left: limit.times ?? 1 }),
    failNext: (failure) => failures.push({ ...failure, left: failure.times ?? 1 }),
    refuseNext: (refusal) => refusals.push({ ...refusal, left: refusal.times ?? 1 }),
    propertiesOf: (mac) => {
      const d = allDevices.get(mac);
      return d ? { ...propsOf(d) } : {};
    },
    actions: {},
    expireMedia: (refuse) => {
      if (refuse) mediaRefusals.push({ status: refuse.status, left: refuse.times ?? 1 });
      else mediaSig = randomBytes(12).toString("hex");
    },
    mediaServed: [],
    refreshDelayMs: 0,
    devicesOf: (email) => {
      const a = accounts.find((x) => x.email === email);
      return a ? devicesOf(a) : [];
    },
    streamTtlSec: [],
    unreachable: null,
    discoveries: 0,
    close: async () => {},
  };

  const issue = (userId: string) => {
    const accessToken = `fake-at-${randomBytes(12).toString("hex")}`;
    const refreshToken = `fake-rt-${randomBytes(12).toString("hex")}`;
    access.set(accessToken, { userId, expired: false });
    refresh.set(refreshToken, { userId, revoked: false });
    fake.issued.push(accessToken, refreshToken);
    return { access_token: accessToken, refresh_token: refreshToken, user_id: userId };
  };

  const take = <T extends { path?: string; left: number }>(list: T[], path: string): T | null => {
    const i = list.findIndex((x) => !x.path || x.path === path);
    if (i < 0) return null;
    const item = list[i] as T;
    if (--item.left <= 0) list.splice(i, 1);
    return item;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const raw = await readAll(req);
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      return send(res, 400, { code: FAKE_CODES.param, msg: "bad json" });
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
    fake.requests.push({ path, query: Object.fromEntries(url.searchParams), headers, body });

    const now = clock();
    if (now - windowStart >= budgetWindowMs) {
      windowStart = now;
      used = 0;
    }
    used++;
    const resetBy = new Date(windowStart + budgetWindowMs).toUTCString();
    const extra: Record<string, string> = { "X-RateLimit-Remaining": String(Math.max(0, budget - used)), "X-RateLimit-Reset-By": resetBy };

    const failure = take(failures, path);
    if (failure?.kind === "drop") {
      req.socket.destroy();
      return;
    }
    if (failure?.kind === "500") return send(res, 500, { code: "500", msg: "fake server error" }, extra);
    if (failure?.kind === "garbage") {
      res.writeHead(200, { "Content-Type": "application/json", ...extra });
      res.end("<html>not json</html>");
      return;
    }

    const limit = take(limits, path) ?? (used > budget ? ({ kind: "http", resetSec: Math.ceil((windowStart + budgetWindowMs - now) / 1000) } as FakeRateLimit) : null);
    if (limit) {
      const h: Record<string, string> = {};
      const header = limit.header ?? "reset-by";
      if (header === "reset-by") h["X-RateLimit-Reset-By"] = new Date(now + limit.resetSec * 1000).toUTCString();
      if (header === "retry-after") h["Retry-After"] = String(limit.resetSec);
      h["X-RateLimit-Remaining"] = "0";
      if (limit.kind === "http") return send(res, 429, { code: "429", msg: "Too Many Requests" }, h);
      return send(res, 200, { code: FAKE_CODES.rateLimit, msg: "RateLimitError", data: {} }, h);
    }

    // ---- media (Wyze's CDN in real life): GET with the list's signature ----
    if (path.startsWith(PATHS.media)) {
      if (req.method !== "GET") return send(res, 405, { msg: "method" });
      fake.mediaServed.push(path);
      const refusal = mediaRefusals[0];
      if (refusal && --refusal.left <= 0) mediaRefusals.shift();
      if (refusal) return send(res, refusal.status, { msg: "Request has expired" });
      if (url.searchParams.get("sig") !== mediaSig) return send(res, 403, { msg: "Request has expired" });
      const ext = path.endsWith(".jpg") ? "jpg" : path.endsWith(".mp4") ? "mp4" : null;
      if (!ext) return send(res, 404, { msg: "not found" });
      const bytes = fx.FAKE_MEDIA[ext];
      res.writeHead(200, { "Content-Type": ext === "jpg" ? "image/jpeg" : "video/mp4", "Content-Length": String(bytes.byteLength) });
      res.end(Buffer.from(bytes));
      return;
    }

    if (req.method !== "POST") return send(res, 405, { msg: "method" });

    // ---- auth host -------------------------------------------------------
    if (path === PATHS.login) {
      const account = accounts.find((a) => a.email === body.email);
      if (!account) return send(res, 400, { errorCode: Number(FAKE_CODES.authCredentials), description: "Invalid user name or password" });
      if (headers.keyid !== account.keyId || headers.apikey !== account.apiKey) {
        return send(res, 401, { errorCode: Number(FAKE_CODES.authApiKey), description: "Invalid api key" });
      }
      if (body.password !== wyzeHash(account.password)) {
        return send(res, 400, { errorCode: Number(FAKE_CODES.authCredentials), description: "Invalid user name or password" });
      }
      if (account.secondFactor === "none") return send(res, 200, { ...issue(account.userId), ...NO_MFA });
      if (!body.verification_code) {
        const session = account.secondFactor === "sms" ? `fake-sms-${randomBytes(6).toString("hex")}` : null;
        if (session) smsSessions.set(session, account.userId);
        return send(res, 200, {
          access_token: "",
          refresh_token: "",
          user_id: account.userId,
          mfa_options: [account.secondFactor === "sms" ? "PrimaryPhone" : "TotpVerificationCode"],
          mfa_details: account.secondFactor === "totp" ? { totp_apps: [{ app_id: "fake-totp-app", app_name: "Authenticator" }] } : null,
          sms_session_id: session,
          email_session_id: null,
        });
      }
      const wantType = account.secondFactor === "sms" ? "PrimaryPhone" : "TotpVerificationCode";
      const idOk = account.secondFactor === "sms" ? smsSessions.get(String(body.verification_id)) === account.userId : body.verification_id === "fake-totp-app";
      if (body.mfa_type !== wantType || !idOk || body.verification_code !== account.code) {
        return send(res, 400, { errorCode: Number(FAKE_CODES.authCode), description: "Verification code is not right" });
      }
      return send(res, 200, { ...issue(account.userId), ...NO_MFA });
    }

    if (path === PATHS.sendSmsCode) {
      const sessionId = url.searchParams.get("sessionId") ?? "";
      const userId = smsSessions.get(sessionId);
      if (!userId || url.searchParams.get("userId") !== userId) return send(res, 400, { errorCode: Number(FAKE_CODES.authCode), description: "No sign-in in progress" });
      const next = `fake-sms-${randomBytes(6).toString("hex")}`;
      smsSessions.set(next, userId);
      fake.smsSent++;
      return send(res, 200, { session_id: next });
    }

    // ---- app host --------------------------------------------------------
    if (path === PATHS.refresh) {
      const session = refresh.get(String(body.refresh_token ?? ""));
      if (fake.refreshDelayMs) await new Promise((r) => setTimeout(r, fake.refreshDelayMs));
      if (!session || session.revoked) return send(res, 200, { code: FAKE_CODES.refreshToken, msg: "RefreshTokenError", data: {} }, extra);
      session.revoked = true;
      const pair = issue(session.userId);
      return send(res, 200, { code: FAKE_CODES.ok, msg: "SUCCESS", data: { access_token: pair.access_token, refresh_token: pair.refresh_token } }, extra);
    }

    if (!path.startsWith("/app/")) return send(res, 404, { msg: "not found" });

    // Wyze answered get_iotc_info with a gateway (Spring style) error, not its envelope, for the
    // request go2rtc v1.10.0 describes (capture 2026-12-05). The HTTP status was not captured; 400 is a guess.
    if (path === PATHS.iotcInfo) return send(res, 400, gatewayError(now, path, 400, "Bad Request"), extra);

    // app-core: the token is in a header and the signature must cover the exact body sent.
    const signed = SIGNED_PATHS.has(path);
    if (signed && !signatureOk(raw, headers, body)) return send(res, 200, { code: FAKE_CODES.signature, ts: now, msg: "SignatureError", data: {} }, extra);
    const session = access.get(String((signed ? headers.access_token : body.access_token) ?? ""));
    if (!session || session.expired) return send(res, 200, { code: FAKE_CODES.accessToken, msg: "AccessTokenError", data: {} }, extra);
    const account = byUser(session.userId);
    if (!account) return send(res, 200, { code: FAKE_CODES.accessToken, msg: "AccessTokenError", data: {} }, extra);
    const refusal = take(refusals, path);
    if (refusal) return send(res, 200, { code: refusal.code, ts: now, msg: "Refused", data: {} }, extra);
    const ok = (data: unknown) => send(res, 200, { code: FAKE_CODES.ok, ts: now, msg: "SUCCESS", data, traceId: randomBytes(16).toString("hex") }, extra);
    const device = () => {
      const mac = String(body.device_mac ?? "");
      return devicesOf(account).find((d) => d.mac === mac && (!body.device_model || d.product_model === body.device_model)) ?? null;
    };

    if (path === PATHS.userInfo) {
      // `cam_plus` is a placeholder until the capture (M3.11) shows where Wyze reports the plan.
      return ok({ user_id: account.userId, email: account.email, nickname: account.nickname, cam_plus: account.camPlus });
    }

    if (path === PATHS.objectList) {
      const list = devicesOf(account);
      const cams = list.filter((d) => d.product_type === "Camera");
      const groups = cams.length
        ? [
            {
              device_list: cams.map((d) => ({ device_mac: d.mac, product_model: d.product_model })),
              group_id: 1,
              group_name: "Home",
              group_type_id: 1,
              group_type_logo_url: "https://fake-wyze.invalid/group.png",
              logo_url: "",
            },
          ]
        : [];
      return ok({ device_group_list: groups, device_list: list, device_sort_list: list.map((d) => ({ mac: d.mac })) });
    }
    if (path === PATHS.deviceInfo) {
      const d = device();
      if (!body.device_mac) return send(res, 200, { code: FAKE_CODES.param, msg: "ParameterError", data: {} }, extra);
      if (!d) return send(res, 200, { code: FAKE_CODES.device, msg: "DeviceNotFound", data: {} }, extra);
      const props = settings.read(d);
      const params = d.device_params;
      // Only cameras have P2P keys: a device Wyze does not type as one keeps the list's (empty) ones.
      const p2p = d.product_type === "Camera" ? fx.iotcInfo(d) : { p2p_id: params.p2p_id ?? "", enr: d.enr, ip: params.ip ?? null, dtls: params.dtls ?? 0 };
      const info = {
        mac: d.mac,
        dtls: p2p.dtls,
        main_device_dtls: params.main_device_dtls ?? 0,
        first_activation_ts: d.first_activation_ts,
        first_binding_ts: d.first_binding_ts,
        enr: p2p.enr,
        nickname: d.nickname,
        timezone_name: d.timezone_name,
        product_model: d.product_model,
        product_type: d.product_type,
        hardware_ver: d.hardware_ver,
        firmware_ver: d.firmware_ver,
        user_role: d.user_role,
        binding_user_nickname: d.binding_user_nickname,
        parent_device_mac: d.parent_device_mac,
        parent_device_enr: d.parent_device_enr,
        binding_ts: d.binding_ts,
        p2p_id: p2p.p2p_id,
        p2p_type: params.p2p_type ?? 0,
        ssid: params.ssid ?? "",
        ip: p2p.ip ?? "",
        public_ip: params.public_ip ?? "",
        property_list: Object.entries(props).map(([pid, value]) => ({ pid, value, ts: now })),
        device_setting: {},
        device_setting_channel: params.device_setting_channel ?? 1,
        timezone_gmt_offset: d.timezone_gmt_offset,
      };
      await settings.wait(d.mac);
      return ok(info);
    }
    if (path === PATHS.setProperty) {
      if (!body.device_mac || typeof body.pid !== "string" || typeof body.pvalue !== "string") return send(res, 200, { code: FAKE_CODES.param, msg: "ParameterError", data: {} }, extra);
      const d = device();
      if (!d) return send(res, 200, { code: FAKE_CODES.device, msg: "DeviceNotFound", data: {} }, extra);
      const p = propsOf(d);
      // Only ids the device has, with a numeric value; P3 and P5 are read-only here (power is an action).
      if (!Object.hasOwn(p, body.pid) || body.pid === "P3" || body.pid === "P5" || !/^\d+$/.test(body.pvalue)) {
        return send(res, 200, { code: FAKE_CODES.param, msg: "ParameterError", data: {} }, extra);
      }
      if (d.mac === readOnlyCamera || !settings.write(d, body.pid, body.pvalue)) {
        return send(res, 200, { code: FAKE_CODES.param, msg: "Refused", data: {} }, extra);
      }
      await settings.wait(d.mac, body.pid);
      return ok({});
    }
    if (path === PATHS.runAction) {
      const mac = String(body.instance_id ?? "");
      const key = String(body.action_key ?? "");
      if (!mac || !key) return send(res, 200, { code: FAKE_CODES.param, msg: "ParameterError", data: {} }, extra);
      const d = devicesOf(account).find((x) => x.mac === mac && (!body.provider_key || x.product_model === body.provider_key));
      if (!d) return send(res, 200, { code: FAKE_CODES.device, msg: "DeviceNotFound", data: {} }, extra);
      if (d.mac === readOnlyCamera) return send(res, 200, { code: FAKE_CODES.param, msg: "Refused", data: {} }, extra);
      const p = propsOf(d);
      if (key === "power_on" || key === "power_off") {
        const on = key === "power_on";
        d.device_params.power_switch = on ? 1 : 2;
        p.P3 = on ? "1" : "0";
      } else if ((key === "siren_on" || key === "siren_off") && "P1049" in p) {
        p.P1049 = key === "siren_on" ? "1" : "2";
      } else if (key !== "restart") {
        return send(res, 200, { code: FAKE_CODES.param, msg: "ParameterError", data: {} }, extra);
      }
      (fake.actions[mac] ??= []).push(key);
      return ok({ session_id: randomBytes(8).toString("hex") });
    }
    if (path === PATHS.eventList) {
      // The capture sent the MAC as both lists; either one filters.
      const listed = Array.isArray(body.device_mac_list) ? body.device_mac_list : Array.isArray(body.device_id_list) ? body.device_id_list : [];
      const macs = listed.map(String);
      const begin = Number(body.begin_time ?? 0);
      const end = Number(body.end_time ?? now);
      const count = Number(body.count ?? 20);
      if (!Number.isFinite(begin) || !Number.isFinite(end) || !Number.isInteger(count) || count < 1) {
        return send(res, 200, { code: FAKE_CODES.param, msg: "ParameterError", data: {} }, extra);
      }
      const cams = devicesOf(account).filter((d) => d.product_type === "Camera" && (!macs.length || macs.includes(d.mac)));
      const all = cams
        .flatMap((d) => fx.events(d, eventsAt))
        .filter((e) => e.event_ts >= begin && e.event_ts <= end)
        .sort((a, b) => (body.order_by === 1 ? a.event_ts - b.event_ts : b.event_ts - a.event_ts));
      const signedUrl = (u: string) => `${fake.origin}${u}?sig=${mediaSig}`;
      const list = all.slice(0, count).map((e) => ({ ...e, file_list: e.file_list.map((f) => ({ type: f.type, url: signedUrl(f.url) })) }));
      return ok({ event_list: list, next_page: all.length > count });
    }
    if (path === PATHS.getStreams) {
      // The capture's request: one device_list entry per camera, provider "webrtc".
      const asked = Array.isArray(body.device_list) ? (body.device_list as Record<string, unknown>[]) : [];
      if (!asked.length || asked.some((x) => !x || typeof x.device_id !== "string")) return send(res, 200, { code: FAKE_CODES.param, msg: "ParameterError", data: {} }, extra);
      const mine = devicesOf(account);
      const found = asked.map((x) => mine.find((d) => d.mac === x.device_id && d.product_type === "Camera" && (!x.device_model || d.product_model === x.device_model)));
      if (found.some((d) => !d)) return send(res, 200, { code: FAKE_CODES.device, msg: "DeviceNotFound", data: {} }, extra);
      const ttl = fake.streamTtlSec.shift() ?? FAKE_STREAM_TTL_SEC;
      return ok((found as FakeDevice[]).map((d) => streamInfo(d, now, ttl)));
    }
    return send(res, 404, { code: "404", msg: "not found" });
  };

  /** One camera's `get-streams` entry, keys as captured (2026-12-10); every secret-looking value invented and fresh. */
  const streamInfo = (d: FakeDevice, now: number, ttlSec: number): Record<string, unknown> => {
    const rand = (n: number) => randomBytes(n).toString("hex");
    const clientId = `fake-viewer-${rand(8)}`;
    const date = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const q = new URLSearchParams({
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-ChannelARN": `arn:aws:kinesisvideo:us-west-2:000000000000:channel/fake-${d.mac}/1`,
      "X-Amz-ClientId": clientId,
      "X-Amz-Credential": `FAKEKEY${rand(6).toUpperCase()}/${date.slice(0, 8)}/us-west-2/kinesisvideo/aws4_request`,
      "X-Amz-Date": date,
      "X-Amz-Expires": String(ttlSec),
      "X-Amz-Security-Token": `fake-session-${rand(24)}`,
      "X-Amz-SignedHeaders": "host",
      "X-Amz-Signature": rand(32),
    });
    const signaling = `${(signalingOrigin ?? fake.origin.replace(/^http/, "ws")).replace(/\/$/, "")}/kvs/?${q.toString()}`;
    const turnUser = `${Math.floor(now / 1000) + ttlSec}:fake-${rand(6)}`;
    const turnCredential = rand(16);
    const authToken = `fake-kvs-${rand(16)}`;
    fake.issued.push(signaling, clientId, turnUser, turnCredential, authToken);
    return {
      property: { "iot-device::iot-state": d.conn_state === 1 ? 1 : 0, "iot-device::iot-power": d.device_params.power_switch === 2 ? 0 : 1 },
      device_id: d.mac,
      provider: "webrtc",
      params: {
        signaling_url: signaling,
        auth_token: authToken,
        ice_servers: [
          { url: "turn:127.0.0.1:3478?transport=udp", username: turnUser, credential: turnCredential },
          { url: "turn:127.0.0.1:3478?transport=tcp", username: turnUser, credential: turnCredential },
          { url: "stun:127.0.0.1:3478", username: "", credential: "" },
          { url: "stun:127.0.0.1:3479", username: "", credential: "" },
          { url: "stun:127.0.0.1:3480", username: "", credential: "" },
        ],
      },
    };
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { msg: "fake crashed" });
    });
  });
  const silent = options.unreachable ? await silentCamera(() => fake.discoveries++) : null;
  const unreachable = silent ? allDevices.get(fx.UNREACHABLE_MAC) : undefined;
  if (silent && unreachable) {
    unreachable.device_params.ip = silent.address;
    fake.unreachable = { mac: unreachable.mac, address: silent.address };
  }
  await new Promise<void>((resolve, reject) => {
    const failed = (err: Error) => {
      silent?.socket.close();
      reject(err);
    };
    server.once("error", failed);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", failed);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  fake.origin = `http://127.0.0.1:${port}`;
  fake.hosts = { auth: fake.origin, app: fake.origin, appCore: fake.origin };
  fake.close = () =>
    new Promise<void>((resolve) => {
      fake.settings.reset();
      silent?.socket.close();
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return fake;
}

/** CC51 framing as go2rtc's `pkg/tutk/dtls` reads it: magic, then the command at byte 4. */
const CC51_MAGIC = [0x51, 0xcc] as const;
const CC51_DISCO = 0x1002;
const CC51_SIZE = 52;

/**
 * A TUTK "camera" on a loopback UDP port that answers CC51 discovery (so the
 * dial never reports "discovery timeout", which would start a LAN search) and
 * nothing after, so the session step times out.
 */
async function silentCamera(onDiscovery: () => void): Promise<{ socket: Socket; address: string }> {
  const socket = createSocket("udp4");
  socket.on("message", (msg, from) => {
    if (msg.length < 6 || msg[0] !== CC51_MAGIC[0] || msg[1] !== CC51_MAGIC[1] || msg.readUInt16LE(4) !== CC51_DISCO) return;
    onDiscovery();
    const reply = Buffer.alloc(CC51_SIZE);
    reply[0] = CC51_MAGIC[0];
    reply[1] = CC51_MAGIC[1];
    reply.writeUInt16LE(CC51_DISCO, 4);
    socket.send(reply, from.port, from.address);
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(0, "127.0.0.1", () => resolve());
  });
  return { socket, address: `127.0.0.1:${socket.address().port}` };
}

/** The second-factor fields of a sign-in that needs none, as captured. */
const NO_MFA = { mfa_options: null, mfa_details: null, sms_session_id: null, email_session_id: null };

/** The gateway's error body (Spring style), as get_iotc_info answered in the capture. */
function gatewayError(now: number, path: string, status: number, error: string): Record<string, unknown> {
  return { timestamp: new Date(now).toISOString(), path, status, error, requestId: randomBytes(4).toString("hex") };
}

/**
 * A signed request as public clients describe it: `signature2` is HMAC-MD5 of
 * the raw body keyed with MD5(access token + secret) in hex, `requestid` is
 * MD5(MD5(nonce)), and the app id and phone id are present.
 */
function signatureOk(raw: string, headers: Record<string, string>, body: Record<string, unknown>): boolean {
  const md5 = (t: string) => createHash("md5").update(t, "utf8").digest("hex");
  const token = headers.access_token ?? "";
  const nonce = typeof body.nonce === "string" ? body.nonce : "";
  if (!token || !nonce || headers.appid !== FAKE_SIGNING.appId || !headers.phoneid || headers.requestid !== md5(md5(nonce))) return false;
  const want = Buffer.from(createHmac("md5", md5(token + FAKE_SIGNING.secret)).update(raw, "utf8").digest("hex"));
  const got = Buffer.from(headers.signature2 ?? "");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Wyze's password hash: MD5 three times, hex. */
export function wyzeHash(password: string): string {
  let out = password;
  for (let i = 0; i < 3; i++) out = createHash("md5").update(out, "utf8").digest("hex");
  return out;
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)), ...headers });
  res.end(text);
}

function readAll(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const signalingOrigin = arg("--signaling-origin");
  const fake = await startFakeWyze({ port: Number(arg("--port") ?? "0"), ...(signalingOrigin ? { signalingOrigin } : {}), unreachable: argv.includes("--unreachable") });
  process.stdout.write(`${JSON.stringify({ event: "ready", origin: fake.origin })}\n`);
  const parentPid = Number(arg("--parent-pid") ?? "0");
  const stop = () => void fake.close().then(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  if (parentPid > 0) {
    setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        stop();
      }
    }, 1000).unref();
  }
}
