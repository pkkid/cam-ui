/**
 * The Wyze client against the fake Wyze server (test/fake-wyze/): sign-in
 * requests, the envelope, refresh once and replay, single-flight refresh,
 * rate limits and their reset, query-only retries, every error mapping, and
 * signed requests to the app-core host (signature checked by the fake, the
 * same refresh, limiter and errors), and
 * a scan of every error and log line for tokens, keys and passwords. Also the
 * backend skeleton. Nothing here reaches a Wyze host (test/setup.ts).
 */

import { createHash } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ACCOUNTS, DEVICES, PLAIN, SMS, TOTP } from "../../../../test/fake-wyze/fixtures";
import { FAKE_CODES, type FakeWyze, PATHS, startFakeWyze } from "../../../../test/fake-wyze/server";
import { BLOCKED_MESSAGE } from "../../../../test/setup";
import { type BrandSecrets, missingMethods } from "../../backend";
import { BackendError } from "../../errors";
import { createWyzeBackend, createWyzeContext, WYZE_CAPABILITIES, WYZE_SETUP } from "./backend";
import { DEFAULT_IDENTITY, hashPassword, SC_SV_BY_PATH, type RequestLogEntry, WYZE_HOSTS, WyzeClient, type WyzeClientOptions, type WyzeTokens } from "./client";
import { MESSAGES } from "./errors";
import { RateLimiter } from "./limiter";
import { requestId, signature, SIGNING_APP_ID } from "./signing";

// Everything any test saw: scanned for secrets at the end.
const seenLogs: RequestLogEntry[] = [];
const seenErrors: unknown[] = [];
const secrets = new Set<string>();

let wyze: FakeWyze;
let now: number;
const clock = () => now;

beforeEach(async () => {
  now = Date.UTC(2026, 11, 5, 12, 0, 0);
  wyze = await startFakeWyze({ clock });
});
afterEach(async () => {
  for (const t of wyze.issued) secrets.add(t);
  // Signatures are derived from the token: none may reach a log or an error either.
  for (const r of wyze.requests) for (const h of ["signature2", "requestid"]) if (r.headers[h]) secrets.add(r.headers[h]);
  await wyze.close();
});

function client(over: Partial<WyzeClientOptions> = {}): WyzeClient & { tokenLog: (WyzeTokens | null)[] } {
  const tokenLog: (WyzeTokens | null)[] = [];
  const c = new WyzeClient({
    hosts: wyze.hosts,
    clock,
    retryBackoffMs: [0, 0],
    onLog: (e) => seenLogs.push(e),
    onTokens: (t) => {
      tokenLog.push(t);
    },
    ...over,
  });
  return Object.assign(c, { tokenLog });
}

async function failure(p: Promise<unknown>): Promise<BackendError> {
  const err = await p.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(BackendError);
  seenErrors.push(err);
  return err as BackendError;
}

type LoginAnswer = { access_token: string; refresh_token: string; user_id: string; mfa_options: string[] | null; sms_session_id: string | null; mfa_details: { totp_apps: { app_id: string }[] } | null };

const login = (c: WyzeClient, a = PLAIN, extra: Record<string, unknown> = {}, password = a.password) =>
  c.auth<LoginAnswer>({ path: PATHS.login, body: { email: a.email, password: hashPassword(password), ...extra }, apiKey: { keyId: a.keyId, apiKey: a.apiKey } });

async function signedIn(over: Partial<WyzeClientOptions> = {}) {
  const c = client(over);
  const r = await login(c);
  await c.setTokens({ accessToken: r.access_token, refreshToken: r.refresh_token });
  return c;
}

const list = (c: WyzeClient) => c.app<{ device_list: { mac: string }[] }>({ path: PATHS.objectList, effect: "query" });

type EventList = { event_list: { event_id: string; device_id: string; event_ts: number }[] };
const KITCHEN = "02AA00000002";
const events = (c: WyzeClient, body: Record<string, unknown> = {}) =>
  c.app<EventList>({
    host: "appCore",
    path: PATHS.eventList,
    body: { device_mac_list: [KITCHEN], begin_time: now - 86_400_000, end_time: now, count: 20, order_by: 2, ...body },
    effect: "query",
  });

describe("sign-in requests", () => {
  it("sends the hashed password and the API key headers, and answers Wyze's tokens", async () => {
    const c = client();
    const r = await login(c);
    expect(r.access_token).toMatch(/^fake-at-/);
    const sent = wyze.requests.at(-1);
    expect(sent?.body.password).toBe(hashPassword(PLAIN.password));
    expect(sent?.body.password).not.toBe(PLAIN.password);
    expect(sent?.headers.keyid).toBe(PLAIN.keyId);
    expect(sent?.headers.apikey).toBe(PLAIN.apiKey);
    expect(sent?.headers["user-agent"]).toMatch(/^Wyze\//);
    // auth never sets the session itself: the backend decides.
    expect(c.signedIn).toBe(false);
  });

  it("hashes like Wyze's apps: MD5 three times", () => {
    const md5 = (s: string) => createHash("md5").update(s).digest("hex");
    expect(md5("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(hashPassword("")).toBe(md5(md5(md5(""))));
    expect(hashPassword("pässword")).toBe(md5(md5(md5("pässword"))));
  });

  it("maps a wrong password and a rejected key, and never retries a failed sign-in", async () => {
    const c = client();
    const wrong = await failure(login(c, PLAIN, {}, "nope"));
    expect(wrong).toMatchObject({ code: "brand_error", message: MESSAGES.credentials, detail: { brand: "wyze", status: 400, brandCode: "1000" } });
    const badKey = await failure(c.auth({ path: PATHS.login, body: { email: PLAIN.email, password: hashPassword(PLAIN.password) }, apiKey: { keyId: PLAIN.keyId, apiKey: "wrong" } }));
    expect(badKey).toMatchObject({ code: "brand_error", message: MESSAGES.apiKey, detail: { status: 401, brandCode: "1003" } });
    expect(wyze.count(PATHS.login)).toBe(2);
  });

  it("does not retry a sign-in on a server error or a dropped connection", async () => {
    const c = client();
    wyze.failNext({ kind: "500", path: PATHS.login });
    expect(await failure(login(c))).toMatchObject({ code: "brand_error", detail: { status: 500 } });
    wyze.failNext({ kind: "drop", path: PATHS.login });
    expect(await failure(login(c))).toMatchObject({ code: "network_error" });
    expect(wyze.count(PATHS.login)).toBe(2);
  });

  it("TOTP: the first answer offers the second factor, the second call with the code gives tokens", async () => {
    const c = client();
    const first = await login(c, TOTP);
    expect(first.mfa_options).toEqual(["TotpVerificationCode"]);
    expect(first.access_token).toBe("");
    const appId = first.mfa_details?.totp_apps[0]?.app_id;
    const wrong = await failure(login(c, TOTP, { mfa_type: "TotpVerificationCode", verification_id: appId, verification_code: "000000" }));
    expect(wrong).toMatchObject({ code: "brand_error", message: MESSAGES.code });
    const ok = await login(c, TOTP, { mfa_type: "TotpVerificationCode", verification_id: appId, verification_code: TOTP.code });
    expect(ok.access_token).toMatch(/^fake-at-/);
  });

  it("SMS: asks for a code with the session id, then signs in with it", async () => {
    const c = client();
    const first = await login(c, SMS);
    expect(first.mfa_options).toEqual(["PrimaryPhone"]);
    const sent = await c.auth<{ session_id: string }>({
      path: PATHS.sendSmsCode,
      query: { mfaPhoneType: "Primary", sessionId: first.sms_session_id ?? "", userId: first.user_id },
    });
    expect(wyze.smsSent).toBe(1);
    const ok = await login(c, SMS, { mfa_type: "PrimaryPhone", verification_id: sent.session_id, verification_code: SMS.code });
    expect(ok.access_token).toMatch(/^fake-at-/);
  });
});

describe("app requests", () => {
  it("adds the common fields and the token, and unwraps the envelope", async () => {
    const c = await signedIn();
    const data = await list(c);
    expect(data.device_list.map((d) => d.mac)).toEqual(DEVICES.map((d) => d.mac));
    const body = wyze.requests.at(-1)?.body ?? {};
    expect(body).toMatchObject({ app_name: "com.hualai.WyzeCam", phone_system_type: 1, ts: now });
    expect(typeof body.phone_id).toBe("string");
    expect(typeof body.sc).toBe("string");
    expect(typeof body.sv).toBe("string");
    expect(body.access_token).toMatch(/^fake-at-/);
  });

  it("passes request fields through (get_device_Info, get_iotc_info)", async () => {
    const c = await signedIn();
    const nursery = DEVICES.find((d) => d.nickname === "Nursery");
    const info = await c.app<{ property_list: { pid: string }[] }>({
      path: PATHS.deviceInfo,
      body: { device_mac: nursery?.mac, device_model: nursery?.product_model },
      effect: "query",
    });
    expect(info.property_list.map((p) => p.pid)).toContain("P3");
    // get_device_Info carries the P2P keys (capture 2026-12-05) and takes its own sc/sv; the list takes the default pair.
    const p2p = info as unknown as { p2p_id: string; enr: string };
    expect(p2p.p2p_id).toBeTruthy();
    expect(p2p.enr).toBeTruthy();
    expect(wyze.requests.at(-1)?.body).toMatchObject({ device_mac: nursery?.mac, ...SC_SV_BY_PATH[PATHS.deviceInfo] });
    await list(c);
    expect(wyze.requests.at(-1)?.body).toMatchObject({ sc: DEFAULT_IDENTITY.sc, sv: DEFAULT_IDENTITY.sv });
  });

  it("get_iotc_info's gateway error (the capture's shape) is brand_error with the status, asked once", async () => {
    const c = await signedIn();
    const before = wyze.count(PATHS.iotcInfo);
    expect(await failure(c.app({ path: PATHS.iotcInfo, body: { device_mac: "02AA00000007", device_model: "HL_PAN3" }, effect: "query" }))).toMatchObject({
      code: "brand_error",
      detail: { status: 400 },
    });
    expect(wyze.count(PATHS.iotcInfo)).toBe(before + 1);
  });

  it("is not_signed_in without tokens, and sends nothing", async () => {
    const c = client();
    expect(await failure(list(c))).toMatchObject({ code: "not_signed_in", detail: { brand: "wyze" } });
    expect(wyze.requests).toHaveLength(0);
  });

  it("uses configured identity headers", async () => {
    const c = await signedIn({ identity: { userAgent: "Custom/1.0", appVersion: "9.9.9", phoneId: "fixed-phone" } });
    await list(c);
    const sent = wyze.requests.at(-1);
    expect(sent?.headers["user-agent"]).toBe("Custom/1.0");
    expect(sent?.body).toMatchObject({ app_version: "9.9.9", phone_id: "fixed-phone" });
  });
});

describe("signed requests (app-core)", () => {
  it("signs a query: token, app id and signature in headers, the body sorted with a nonce, and the envelope unwrapped", async () => {
    const c = await signedIn({ identity: { phoneId: "fixed-phone", appVersion: "9.9.9" } });
    const data = await events(c);
    expect(data.event_list.length).toBeGreaterThan(0);
    expect(data.event_list.every((e) => e.device_id === KITCHEN)).toBe(true);
    const sent = wyze.requests.at(-1);
    const token = c.tokenLog.at(-1)?.accessToken ?? "";
    expect(sent?.path).toBe(PATHS.eventList);
    expect(sent?.body).toEqual({ begin_time: now - 86_400_000, count: 20, device_mac_list: [KITCHEN], end_time: now, nonce: String(now), order_by: 2 });
    expect(Object.keys(sent?.body ?? {})).toEqual(Object.keys(sent?.body ?? {}).sort());
    // No common fields, and the token travels in a header only.
    expect(sent?.body.access_token).toBeUndefined();
    expect(sent?.body.sc).toBeUndefined();
    expect(sent?.headers).toMatchObject({
      access_token: token,
      appid: SIGNING_APP_ID,
      appinfo: "wyze_android_9.9.9",
      phoneid: "fixed-phone",
      requestid: requestId(String(now)),
      signature2: signature(JSON.stringify(sent?.body), token),
    });
  });

  it("the fake refuses a bad signature: brand_error with the code, not retried, and the session kept", async () => {
    const c = await signedIn();
    const token = c.tokenLog.at(-1)?.accessToken ?? "";
    const tamper: typeof fetch = (input, init) => {
      const headers = { ...(init?.headers as Record<string, string>), signature2: "0".repeat(32) };
      return globalThis.fetch(input, { ...init, headers });
    };
    const bad = client({ fetch: tamper, tokens: { accessToken: token, refreshToken: "unused" } });
    const before = wyze.count(PATHS.eventList);
    expect(await failure(events(bad))).toMatchObject({ code: "brand_error", detail: { brandCode: FAKE_CODES.signature, status: 200 } });
    expect(wyze.count(PATHS.eventList)).toBe(before + 1);
    expect(bad.signedIn).toBe(true);
    // A body changed after signing is refused too.
    const rewrite: typeof fetch = (input, init) => globalThis.fetch(input, { ...init, body: String(init?.body).replace('"count":20', '"count":21') });
    expect(await failure(events(client({ fetch: rewrite, tokens: { accessToken: token, refreshToken: "unused" } })))).toMatchObject({
      detail: { brandCode: FAKE_CODES.signature },
    });
    // The same request signed properly answers.
    expect((await events(c)).event_list.length).toBeGreaterThan(0);
  });

  it("refreshes once on 2001 and replays on app-core, signed again with the new token", async () => {
    // app-core is its own origin here (localhost names the fake too), so the URLs show which host each attempt went to.
    const urls: string[] = [];
    const record: typeof fetch = (input, init) => {
      urls.push(String(input));
      return globalThis.fetch(String(input).replace("//localhost:", "//127.0.0.1:"), init);
    };
    const appCore = wyze.origin.replace("127.0.0.1", "localhost");
    const c = await signedIn({ fetch: record, hosts: { ...wyze.hosts, appCore } });
    const old = c.tokenLog.at(-1)?.accessToken;
    wyze.expireAccessTokens();
    now += 5;
    urls.length = 0;
    await events(c);
    expect(urls).toEqual([`${appCore}${PATHS.eventList}`, `${wyze.origin}${PATHS.refresh}`, `${appCore}${PATHS.eventList}`]);
    expect(wyze.count(PATHS.refresh)).toBe(1);
    expect(wyze.count(PATHS.eventList)).toBe(2);
    const fresh = c.tokenLog.at(-1)?.accessToken ?? "";
    expect(fresh).not.toBe(old);
    const [first, replay] = wyze.requests.filter((r) => r.path === PATHS.eventList);
    expect(first?.headers.access_token).toBe(old);
    expect(replay?.headers.access_token).toBe(fresh);
    expect(replay?.headers.signature2).toBe(signature(JSON.stringify(replay?.body), fresh));
    expect(replay?.headers.signature2).not.toBe(first?.headers.signature2);
  });

  it("single flight across hosts: app and app-core requests share one refresh", async () => {
    const c = await signedIn();
    wyze.expireAccessTokens();
    wyze.refreshDelayMs = 80;
    await Promise.all([list(c), events(c), list(c), events(c)]);
    expect(wyze.count(PATHS.refresh)).toBe(1);
  });

  it("a refused refresh ends the session from app-core too", async () => {
    const c = await signedIn();
    wyze.expireAccessTokens();
    wyze.revokeRefreshTokens();
    expect(await failure(events(c))).toMatchObject({ code: "not_signed_in" });
    expect(c.signedIn).toBe(false);
  });

  it("shares the rate limit with the app host: a limit on app-core pauses the app host, and the other way", async () => {
    const c = await signedIn();
    wyze.rateLimit({ kind: "http", resetSec: 30, path: PATHS.eventList });
    expect(await failure(events(c))).toMatchObject({ code: "rate_limited", detail: { status: 429, retryAfterSec: 30 } });
    const sent = wyze.requests.length;
    expect(await failure(list(c))).toMatchObject({ code: "rate_limited" });
    expect(wyze.requests.length).toBe(sent);
    now += 30_001;
    wyze.rateLimit({ kind: "code", resetSec: 20, path: PATHS.objectList });
    expect(await failure(list(c))).toMatchObject({ code: "rate_limited", detail: { brandCode: "1015" } });
    const after = wyze.requests.length;
    expect(await failure(events(c))).toMatchObject({ code: "rate_limited" });
    expect(wyze.requests.length).toBe(after);
  });

  it("shares request slots with the app host: an app request waits for a held app-core one", async () => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const holdEvents: typeof fetch = async (input, init) => {
      if (String(input).includes(PATHS.eventList)) await held;
      return globalThis.fetch(input, init);
    };
    const c = await signedIn({ fetch: holdEvents, limiter: new RateLimiter({ clock, maxInFlight: 1 }) });
    const pending = events(c);
    const listed = list(c);
    await new Promise((r) => setTimeout(r, 50));
    expect(wyze.count(PATHS.objectList)).toBe(0);
    release();
    await Promise.all([pending, listed]);
    expect(wyze.requests.map((r) => r.path).slice(-2)).toEqual([PATHS.eventList, PATHS.objectList]);
  });

  it("retries a query after a 5xx, and maps a bad parameter", async () => {
    const c = await signedIn();
    wyze.failNext({ kind: "500", path: PATHS.eventList });
    await events(c);
    expect(wyze.count(PATHS.eventList)).toBe(2);
    expect(await failure(events(c, { count: 0 }))).toMatchObject({ code: "brand_error", message: MESSAGES.param });
  });

  it("logs the host and path only", async () => {
    const logs: RequestLogEntry[] = [];
    const c = await signedIn({ onLog: (e) => logs.push(e) });
    await events(c);
    expect(logs.at(-1)).toEqual({ host: "appCore", path: PATHS.eventList, status: 200, brandCode: "1", ms: 0, outcome: "ok" });
  });
});

describe("token refresh", () => {
  it("refreshes once on 2001 and replays, handing the new pair to onTokens", async () => {
    const c = await signedIn();
    wyze.expireAccessTokens();
    const data = await list(c);
    expect(data.device_list.length).toBe(DEVICES.length);
    expect(wyze.count(PATHS.refresh)).toBe(1);
    expect(wyze.count(PATHS.objectList)).toBe(2);
    const latest = c.tokenLog.at(-1);
    expect(latest?.accessToken).toMatch(/^fake-at-/);
    expect(wyze.requests.at(-1)?.body.access_token).toBe(latest?.accessToken);
    // The refresh request carries the refresh token, not the access token.
    const refresh = wyze.requests.find((r) => r.path === PATHS.refresh);
    expect(refresh?.body.refresh_token).toMatch(/^fake-rt-/);
    expect(refresh?.body.access_token).toBeUndefined();
  });

  it("works from stored tokens after a restart", async () => {
    const first = await signedIn();
    const tokens = first.tokenLog.at(-1) as WyzeTokens;
    wyze.expireAccessTokens();
    const second = client({ tokens });
    await list(second);
    expect(wyze.count(PATHS.refresh)).toBe(1);
  });

  it("single flight: concurrent requests share one refresh", async () => {
    const c = await signedIn();
    wyze.expireAccessTokens();
    wyze.refreshDelayMs = 80;
    const results = await Promise.all(Array.from({ length: 5 }, () => list(c)));
    expect(results.every((r) => r.device_list.length === DEVICES.length)).toBe(true);
    expect(wyze.count(PATHS.refresh)).toBe(1);
    expect(wyze.count(PATHS.objectList)).toBe(10);
  });

  it("refreshes at most once per request: 2001 again after the replay is not_signed_in", async () => {
    // Expire the refreshed token too, as soon as it is issued.
    const expireAfterRefresh: typeof fetch = async (input, init) => {
      const res = await globalThis.fetch(input, init);
      if (String(input).endsWith(PATHS.refresh)) wyze.expireAccessTokens();
      return res;
    };
    const c = await signedIn({ fetch: expireAfterRefresh });
    wyze.expireAccessTokens();
    const err = await failure(list(c));
    expect(err).toMatchObject({ code: "not_signed_in", message: MESSAGES.sessionEnded, detail: { brandCode: "2001" } });
    expect(wyze.count(PATHS.refresh)).toBe(1);
    expect(c.signedIn).toBe(false);
    expect(c.tokenLog.at(-1)).toBeNull();
  });

  it("a refused refresh ends the session: not_signed_in, tokens cleared, nothing more sent", async () => {
    const c = await signedIn();
    wyze.expireAccessTokens();
    wyze.revokeRefreshTokens();
    expect(await failure(list(c))).toMatchObject({ code: "not_signed_in", message: MESSAGES.sessionEnded, detail: { brandCode: "2002" } });
    expect(c.signedIn).toBe(false);
    expect(c.tokenLog.at(-1)).toBeNull();
    const before = wyze.requests.length;
    expect(await failure(list(c))).toMatchObject({ code: "not_signed_in" });
    expect(wyze.requests.length).toBe(before);
  });

  it("a refresh that finishes after logout does not bring the session back", async () => {
    const c = await signedIn();
    wyze.expireAccessTokens();
    wyze.refreshDelayMs = 50;
    const pending = list(c);
    while (wyze.count(PATHS.refresh) === 0) await new Promise((r) => setTimeout(r, 2));
    await c.logout();
    expect(await failure(pending)).toMatchObject({ code: "not_signed_in" });
    expect(c.signedIn).toBe(false);
    expect(c.tokenLog.at(-1)).toBeNull();
  });

  it("a refused refresh does not end a session signed in again meanwhile", async () => {
    const c = await signedIn();
    wyze.expireAccessTokens();
    wyze.revokeRefreshTokens();
    wyze.refreshDelayMs = 50;
    const pending = list(c);
    while (wyze.count(PATHS.refresh) === 0) await new Promise((r) => setTimeout(r, 2));
    const r = await login(c);
    const fresh = { accessToken: r.access_token, refreshToken: r.refresh_token };
    await c.setTokens(fresh);
    await pending.catch((e: unknown) => seenErrors.push(e));
    expect(c.signedIn).toBe(true);
    expect(c.tokenLog.at(-1)).toEqual(fresh);
    await list(c);
  });

  it("a refresh that succeeds after a new sign-in does not replay the old request under the new session", async () => {
    const c = await signedIn();
    wyze.expireAccessTokens();
    wyze.refreshDelayMs = 50;
    const pending = list(c);
    while (wyze.count(PATHS.refresh) === 0) await new Promise((r) => setTimeout(r, 2));
    const r = await login(c);
    const fresh = { accessToken: r.access_token, refreshToken: r.refresh_token };
    await c.setTokens(fresh);
    const lists = wyze.count(PATHS.objectList);
    expect(await failure(pending)).toMatchObject({ code: "not_signed_in", message: MESSAGES.sessionEnded });
    expect(wyze.count(PATHS.objectList)).toBe(lists);
    expect(c.tokenLog.at(-1)).toEqual(fresh);
  });

  it("an answer that arrives after logout is not returned", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const delayed: typeof fetch = async (input, init) => {
      const res = await globalThis.fetch(input, init);
      if (String(input).endsWith(PATHS.objectList)) await gate;
      return res;
    };
    const c = await signedIn({ fetch: delayed });
    const pending = list(c);
    while (wyze.count(PATHS.objectList) === 0) await new Promise((r) => setTimeout(r, 2));
    await c.logout();
    release();
    expect(await failure(pending)).toMatchObject({ code: "not_signed_in", message: MESSAGES.sessionEnded });
  });

  it("binds writes to the initiating session while waiting for a slot and behind other writes", async () => {
    const limiter = new RateLimiter({ clock, maxInFlight: 1 });
    const c = await signedIn({ limiter });
    const release = await limiter.acquire();
    const write = () => c.app({ path: PATHS.setProperty, body: { device_mac: KITCHEN, pid: "P1", pvalue: "1" } });
    const waiting = write();
    const queued = write();
    await Promise.resolve();
    await c.logout();
    await c.setTokens({ accessToken: "other", refreshToken: "other" });
    release();
    expect(await failure(waiting)).toMatchObject({ code: "not_signed_in" });
    expect(await failure(queued)).toMatchObject({ code: "not_signed_in" });
    expect(wyze.count(PATHS.setProperty)).toBe(0);
    expect(c.signedIn).toBe(true);
  });

  it("logout forgets the tokens", async () => {
    const c = await signedIn();
    await c.logout();
    expect(c.signedIn).toBe(false);
    expect(c.tokenLog.at(-1)).toBeNull();
  });
});

describe("rate limits", () => {
  it("HTTP 429: rate_limited with Wyze's reset, and nothing is sent until it passes", async () => {
    const c = await signedIn();
    wyze.rateLimit({ kind: "http", resetSec: 120 });
    const err = await failure(list(c));
    expect(err).toMatchObject({ code: "rate_limited", message: "Wyze is limiting requests. Try again in 2m.", detail: { brand: "wyze", status: 429, retryAfterSec: 120 } });
    const sent = wyze.requests.length;
    now += 60_000;
    expect(await failure(list(c))).toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 60 } });
    expect(wyze.requests.length).toBe(sent);
    now += 60_001;
    await list(c);
    expect(wyze.requests.length).toBe(sent + 1);
  });

  it("Wyze's rate-limit code with Retry-After", async () => {
    const c = await signedIn();
    wyze.rateLimit({ kind: "code", resetSec: 45, header: "retry-after" });
    expect(await failure(list(c))).toMatchObject({ code: "rate_limited", message: "Wyze is limiting requests. Try again in 45s.", detail: { retryAfterSec: 45, brandCode: "1015" } });
  });

  it("a request already queued behind the limited one is not sent", async () => {
    const c = await signedIn({ limiter: new RateLimiter({ clock, maxInFlight: 1 }) });
    wyze.rateLimit({ kind: "http", resetSec: 30 });
    const sent = wyze.requests.length;
    const [a, b] = await Promise.all([failure(list(c)), failure(list(c))]);
    expect(a).toMatchObject({ code: "rate_limited", detail: { status: 429, retryAfterSec: 30 } });
    expect(b).toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 30 } });
    expect(wyze.requests.length).toBe(sent + 1);
  });

  it("an answer is rate limited when either code field says so", async () => {
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 400, headers: { "Retry-After": "7" } });
    const c = client({ fetch: async () => answer({ code: "1", errorCode: 1015 }) });
    expect(await failure(login(c))).toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 7 } });
    expect(c.limiter.pausedFor()).toBe(7_000);
  });

  it("Wyze's rate-limit code on sign-in is rate_limited too", async () => {
    const c = client();
    wyze.rateLimit({ kind: "code", resetSec: 90, path: PATHS.login });
    expect(await failure(login(c))).toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 90, brandCode: "1015" } });
    expect(await failure(login(c))).toMatchObject({ code: "rate_limited" });
    expect(wyze.count(PATHS.login)).toBe(1);
  });

  it("a 429 with no reset pauses for a minute", async () => {
    const c = await signedIn();
    wyze.rateLimit({ kind: "http", resetSec: 0, header: "none" });
    expect(await failure(list(c))).toMatchObject({ code: "rate_limited", detail: { retryAfterSec: 60 } });
  });

  it("sign-in rate limits come back as rate_limited and are not retried", async () => {
    const c = client();
    wyze.rateLimit({ kind: "http", resetSec: 300, path: PATHS.login });
    expect(await failure(login(c))).toMatchObject({ code: "rate_limited", message: "Wyze is limiting requests. Try again in 5m.", detail: { retryAfterSec: 300 } });
    expect(wyze.count(PATHS.login)).toBe(1);
  });

  it("stops at X-RateLimit-Remaining 0 until X-RateLimit-Reset-By", async () => {
    await wyze.close();
    wyze = await startFakeWyze({ budget: 2, clock });
    const c = await signedIn(); // request 1
    await list(c); // request 2: Remaining 0
    const sent = wyze.requests.length;
    expect(await failure(list(c))).toMatchObject({ code: "rate_limited" });
    expect(wyze.requests.length).toBe(sent);
  });

  it("the default limiter allows 30 requests a minute", () => {
    const limiter = client().limiter;
    expect(limiter.perWindow).toBe(30);
    expect(limiter.windowMs).toBe(60_000);
  });
});

describe("retries", () => {
  it("retries a query after a 5xx or a dropped connection", async () => {
    const c = await signedIn();
    wyze.failNext({ kind: "500", path: PATHS.objectList });
    await list(c);
    wyze.failNext({ kind: "drop", path: PATHS.objectList });
    await list(c);
    expect(wyze.count(PATHS.objectList)).toBe(4);
  });

  it("gives up after two retries", async () => {
    const c = await signedIn();
    wyze.failNext({ kind: "500", path: PATHS.objectList, times: 3 });
    expect(await failure(list(c))).toMatchObject({ code: "brand_error", detail: { status: 500 } });
    expect(wyze.count(PATHS.objectList)).toBe(3);
  });

  it("never retries a write", async () => {
    const c = await signedIn();
    wyze.failNext({ kind: "500", path: PATHS.deviceInfo });
    expect(await failure(c.app({ path: PATHS.deviceInfo, body: { device_mac: DEVICES[0]?.mac } }))).toMatchObject({ code: "brand_error", detail: { status: 500 } });
    wyze.failNext({ kind: "drop", path: PATHS.deviceInfo });
    expect(await failure(c.app({ path: PATHS.deviceInfo, body: { device_mac: DEVICES[0]?.mac } }))).toMatchObject({ code: "network_error" });
    expect(wyze.count(PATHS.deviceInfo)).toBe(2);
  });
});

describe("error mapping", () => {
  it("an answer that is not JSON is brand_error", async () => {
    const c = await signedIn();
    wyze.failNext({ kind: "garbage", path: PATHS.objectList });
    expect(await failure(list(c))).toMatchObject({ code: "brand_error", message: MESSAGES.unreadable });
  });

  it("an unknown device and a refused value are brand_error", async () => {
    const c = await signedIn();
    expect(await failure(c.app({ path: PATHS.deviceInfo, body: { device_mac: "02FFFFFFFFFF" }, effect: "query" }))).toMatchObject({
      code: "brand_error",
      message: MESSAGES.device,
      detail: { brandCode: "3001" },
    });
    expect(await failure(c.app({ path: PATHS.deviceInfo, body: {}, effect: "query" }))).toMatchObject({ code: "brand_error", message: MESSAGES.param, detail: { brandCode: "1001" } });
  });

  it("an unknown path is brand_error with the status", async () => {
    const c = await signedIn();
    expect(await failure(c.app({ path: "/app/v2/nope", effect: "query" }))).toMatchObject({ code: "brand_error", detail: { status: 404 } });
  });

  it("an unreachable host is network_error", async () => {
    const origin = wyze.origin;
    await wyze.close();
    const c = new WyzeClient({ hosts: { auth: origin, app: origin }, retryBackoffMs: [0, 0], tokens: { accessToken: "a", refreshToken: "r" } });
    expect(await failure(c.app({ path: PATHS.objectList, effect: "query" }))).toMatchObject({ code: "network_error", message: MESSAGES.offline });
    wyze = await startFakeWyze({ clock });
  });

  it("a request that takes too long is network_error", async () => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const c = client({ fetch: hang, timeoutMs: 20, tokens: { accessToken: "a", refreshToken: "r" } });
    expect(await failure(c.app({ path: PATHS.objectList }))).toMatchObject({ code: "network_error", message: "Wyze did not answer within 1 s." });
  });

  it("a too-large answer is brand_error", async () => {
    const big: typeof fetch = async () => new Response("{}", { headers: { "Content-Length": String(50 * 1024 * 1024) } });
    const c = client({ fetch: big, tokens: { accessToken: "a", refreshToken: "r" } });
    expect(await failure(c.app({ path: PATHS.objectList }))).toMatchObject({ code: "brand_error", message: MESSAGES.tooLarge });
  });

  it("refuses a plain http host that is not loopback", () => {
    expect(() => new WyzeClient({ hosts: { app: "http://example.com" } })).toThrow(/https/);
    expect(() => new WyzeClient({ hosts: { app: "http://127.0.0.1:1" } })).not.toThrow();
  });
});

describe("the sandbox", () => {
  it("defaults to Wyze's real hosts, which test/setup.ts blocks before anything is sent", async () => {
    expect(WYZE_HOSTS).toEqual({ auth: "https://auth-prod.api.wyze.com", app: "https://api.wyzecam.com", appCore: "https://app-core.cloud.wyze.com" });
    await expect(globalThis.fetch(`${WYZE_HOSTS.app}/app/v2/home_page/get_object_list`, { method: "POST" })).rejects.toThrow(BLOCKED_MESSAGE);
    const real = new WyzeClient({ retryBackoffMs: [0, 0], tokens: { accessToken: "a", refreshToken: "r" } });
    expect(await failure(real.app({ path: PATHS.objectList, effect: "query" }))).toMatchObject({ code: "network_error" });
    expect(await failure(real.auth({ path: PATHS.login, body: {} }))).toMatchObject({ code: "network_error" });
    expect(await failure(real.app({ host: "appCore", path: PATHS.eventList, effect: "query" }))).toMatchObject({ code: "network_error" });
  });
});

describe("backend skeleton", () => {
  const memory = (): BrandSecrets & { data: Record<string, unknown> | null } => {
    const s = {
      data: null as Record<string, unknown> | null,
      load: async () => s.data,
      save: async (d: Record<string, unknown>) => {
        s.data = structuredClone(d);
        return "keychain" as const;
      },
      clear: async () => {
        s.data = null;
      },
      storage: async () => "keychain" as const,
    };
    return s;
  };

  it("declares the account setup with a second factor, and only capabilities it can back", () => {
    const backend = createWyzeBackend({ secrets: memory() });
    expect(backend.brand).toBe("wyze");
    expect(backend.label).toBe("Wyze");
    expect(backend.setup).toBe(WYZE_SETUP);
    expect(WYZE_SETUP).toMatchObject({ kind: "account", secondFactor: true });
    if (WYZE_SETUP.kind !== "account") throw new Error("account setup");
    expect(WYZE_SETUP.fields.map((f) => [f.name, f.secret])).toEqual([
      ["email", false],
      ["password", true],
      ["keyId", false],
      ["apiKey", true],
    ]);
    expect(backend.capabilities).toEqual(WYZE_CAPABILITIES);
    expect(missingMethods(backend)).toEqual([]);
  });

  it("signed out: status says so, cameras and sources need a session, and nothing touches the network", async () => {
    const backend = createWyzeBackend({ secrets: memory(), hosts: wyze.hosts });
    await expect(backend.status()).resolves.toMatchObject({ brand: "wyze", signedIn: false, storage: "keychain" });
    // Cameras and sources (M3.7) need a session.
    for (const call of [() => backend.cameras(), () => backend.sources()]) {
      seenErrors.push(await call().catch((e: unknown) => e));
      expect(seenErrors.at(-1)).toMatchObject({ code: "not_signed_in" });
    }
    expect(wyze.requests).toHaveLength(0);
  });

  it("the context builds the client from the stored section: tokens kept, phone id made once, tokens saved on change", async () => {
    const store = memory();
    const ctx = createWyzeContext({ secrets: store, hosts: wyze.hosts, clock });
    const c = await ctx.client();
    expect(await ctx.client()).toBe(c);
    const phoneId = store.data?.phoneId;
    expect(typeof phoneId).toBe("string");
    const r = await login(c);
    await c.setTokens({ accessToken: r.access_token, refreshToken: r.refresh_token });
    expect(store.data?.tokens).toEqual({ accessToken: r.access_token, refreshToken: r.refresh_token });
    expect(store.data).not.toHaveProperty("password");

    // A restart: a new context over the same section is signed in with the same phone id, and refreshes.
    wyze.expireAccessTokens();
    const again = createWyzeContext({ secrets: store, hosts: wyze.hosts, clock });
    const c2 = await again.client();
    expect(c2.signedIn).toBe(true);
    await list(c2);
    expect(wyze.requests.at(-1)?.body.phone_id).toBe(phoneId);
    expect((store.data?.tokens as WyzeTokens).accessToken).not.toBe(r.access_token);

    await c2.logout();
    expect(store.data).not.toHaveProperty("tokens");
  });
});

describe("limiter wiring", () => {
  it("shares one injected limiter", async () => {
    const limiter = new RateLimiter({ clock });
    const c = await signedIn({ limiter });
    expect(c.limiter).toBe(limiter);
  });
});

describe("secrets", () => {
 it("no error or log line from any test above holds a token, key, password or camera secret", () => {
  // Every error and log line from every test above: no token, key, password or camera secret.
  for (const a of ACCOUNTS) for (const v of [a.password, hashPassword(a.password), a.keyId, a.apiKey]) secrets.add(v);
  for (const d of DEVICES) for (const v of [d.device_params.p2p_id, d.enr, d.device_params.ip]) if (v) secrets.add(v);
  for (const v of ["fake-at-", "fake-rt-", "fake-sms-", "fake-apikey", "fake-keyid", "fakeEnr", "FAKEP2P", "192.0.2."]) secrets.add(v);
  const text = JSON.stringify([
    seenLogs,
    seenErrors.map((e) => (e instanceof Error ? { name: e.name, message: e.message, stack: e.stack?.split("\n")[0], detail: (e as BackendError).detail } : e)),
  ]);
  expect(seenLogs.length).toBeGreaterThan(50);
  expect(seenErrors.length).toBeGreaterThan(20);
  const leaked = [...secrets].filter((s) => text.includes(s));
  expect(leaked).toEqual([]);
 });
});
