/**
 * Wyze sign-in, the second factor, sign-out, status and account details,
 * against the fake Wyze server (test/fake-wyze/), directly and through
 * `engine.execute`. Ends with a scan: no token, API key or password (plain
 * or hashed) in the stored section, a result, an error or a log line.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PLAIN, SMS, TOTP } from "../../../../test/fake-wyze/fixtures";
import { type FakeWyze, PATHS, startFakeWyze } from "../../../../test/fake-wyze/server";
import type { BrandSecrets } from "../../backend";
import { runErr, runOk } from "../../commands/testkit";
import { createEngine } from "../../engine";
import { BackendError } from "../../errors";
import type { AccountSummary, BrandStatus, LoginOutcome } from "../../model";
import { CAM_PLUS } from "./account";
import { HINTS, PENDING_MS } from "./auth";
import { createWyzeBackend, type WyzeStored } from "./backend";
import { hashPassword, type RequestLogEntry } from "./client";
import { MESSAGES } from "./errors";

type Account = { email: string; password: string; keyId: string; apiKey: string; code: string };

const seen: unknown[] = [];
const logs: RequestLogEntry[] = [];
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
  await wyze.close();
});

type Store = BrandSecrets & { data: Record<string, unknown> | null; saves: Record<string, unknown>[] };

function store(kind: "keychain" | "memory" = "keychain"): Store {
  const s: Store = {
    data: null,
    saves: [],
    load: async () => (s.data ? structuredClone(s.data) : null),
    save: async (d) => {
      s.data = structuredClone(d);
      s.saves.push(structuredClone(d));
      return kind;
    },
    clear: async () => {
      s.data = null;
    },
    storage: async () => kind,
  };
  return s;
}

function backend(s: Store = store()) {
  return createWyzeBackend({ secrets: s, hosts: wyze.hosts, clock, retryBackoffMs: [0, 0], onLog: (e) => logs.push(e) });
}

const fields = (a: Account, over: Partial<Record<"email" | "password" | "keyId" | "apiKey", string>> = {}) => {
  for (const v of [a.password, hashPassword(a.password), a.apiKey]) secrets.add(v);
  return { email: a.email, password: a.password, keyId: a.keyId, apiKey: a.apiKey, ...over };
};

async function failure(p: Promise<unknown>): Promise<BackendError> {
  const err = await p.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: unknown) => e,
  );
  seen.push(err);
  if (!(err instanceof BackendError)) throw err;
  return err;
}

async function keep<T>(p: Promise<T>): Promise<T> {
  const v = await p;
  seen.push(v);
  return v;
}

describe("sign-in without a code", () => {
  it("signs in, stores tokens, Key ID and API Key, never the password, and reports status", async () => {
    const s = store();
    const b = backend(s);
    expect(await keep(b.login(fields(PLAIN)))).toEqual({ state: "signed_in" });

    const login = wyze.requests.find((r) => r.path === PATHS.login);
    expect(login?.headers.keyid).toBe(PLAIN.keyId);
    expect(login?.headers.apikey).toBe(PLAIN.apiKey);
    expect(login?.body.password).toBe(hashPassword(PLAIN.password));

    const stored = s.data as WyzeStored;
    expect(stored.tokens?.accessToken).toBeTruthy();
    expect(stored).toMatchObject({ keyId: PLAIN.keyId, apiKey: PLAIN.apiKey, account: PLAIN.email, since: new Date(now).toISOString() });
    expect(typeof stored.phoneId).toBe("string");

    expect(await keep(b.status())).toEqual({
      brand: "wyze",
      signedIn: true,
      pending: false,
      account: PLAIN.email,
      keyIdLast4: PLAIN.keyId.slice(-4),
      since: new Date(now).toISOString(),
      storage: "keychain",
    });
  });

  it("reports memory storage when there is no real keychain", async () => {
    const b = backend(store("memory"));
    await b.login(fields(PLAIN));
    expect(await b.status()).toMatchObject({ signedIn: true, storage: "memory" });
  });

  it("reads email, name and Cam Plus for account details", async () => {
    const b = backend();
    await b.login(fields(PLAIN));
    expect(await keep(b.accountInfo?.() as Promise<unknown>)).toEqual({ email: PLAIN.email, name: "Plain Example", plan: null });
  });

  it("forgets the last account's cameras when another signs in", async () => {
    const s = store();
    s.data = { cameras: { old: { p2pId: "fake" } }, phoneId: "fake-phone" };
    await backend(s).login(fields(PLAIN));
    expect(s.data).not.toHaveProperty("cameras");
    expect(s.data).toMatchObject({ phoneId: "fake-phone" });
  });
});

describe("second factor", () => {
  it("TOTP: needs_verification, a wrong code keeps it waiting, the right code signs in", async () => {
    const s = store();
    const b = backend(s);
    expect(await keep(b.login(fields(TOTP)))).toEqual({ state: "needs_verification", hint: HINTS.totp, offered: ["totp"] });
    expect(await b.status()).toMatchObject({ signedIn: false, pending: true, account: null });
    expect(s.data).not.toHaveProperty("tokens");

    const wrong = await failure(b.verify?.("000000") as Promise<void>);
    expect(wrong).toMatchObject({ code: "brand_error", message: MESSAGES.code });
    expect(await b.status()).toMatchObject({ pending: true });

    await keep(b.verify?.(TOTP.code) as Promise<void>);
    expect(wyze.requests.at(-1)?.body).toMatchObject({ mfa_type: "TotpVerificationCode", verification_id: "fake-totp-app", verification_code: TOTP.code });
    expect(await b.status()).toMatchObject({ signedIn: true, pending: false, account: TOTP.email });
    expect(await b.accountInfo?.()).toEqual({ email: TOTP.email, name: "Totp Example", plan: CAM_PLUS });
    expect(wyze.count(PATHS.sendSmsCode)).toBe(0);
  });

  it("SMS: asks Wyze to send the code, then signs in with it", async () => {
    const b = backend();
    expect(await keep(b.login(fields(SMS)))).toEqual({ state: "needs_verification", hint: HINTS.sms, offered: ["sms"] });
    expect(wyze.smsSent).toBe(1);
    await b.verify?.(SMS.code);
    expect(wyze.requests.at(-1)?.body).toMatchObject({ mfa_type: "PrimaryPhone", verification_code: SMS.code });
    expect(await b.status()).toMatchObject({ signedIn: true, pending: false });
  });

  it("a waiting sign-in expires, and verify without one is bad_params", async () => {
    const b = backend();
    expect((await failure(b.verify?.("123456") as Promise<void>)).code).toBe("bad_params");
    await b.login(fields(TOTP));
    now += PENDING_MS;
    expect(await b.status()).toMatchObject({ pending: false });
    expect((await failure(b.verify?.(TOTP.code) as Promise<void>)).code).toBe("bad_params");
    expect(wyze.count(PATHS.login)).toBe(1);
  });
});

describe("failures", () => {
  it("wrong password: Wyze's reason in plain words, not signed in, not retried", async () => {
    const s = store();
    const b = backend(s);
    const err = await failure(b.login(fields(PLAIN, { password: "fake-wrong-password" })));
    secrets.add("fake-wrong-password");
    expect(err).toMatchObject({ code: "brand_error", message: MESSAGES.credentials });
    expect(wyze.count(PATHS.login)).toBe(1);
    expect(await b.status()).toMatchObject({ signedIn: false, pending: false });
    expect(s.data).not.toHaveProperty("tokens");
    expect(s.data).not.toHaveProperty("apiKey");
  });

  it("rejected key: sign-in.md's message", async () => {
    const err = await failure(backend().login(fields(PLAIN, { apiKey: "fake-apikey-rejected" })));
    secrets.add("fake-apikey-rejected");
    expect(err).toMatchObject({ code: "brand_error", message: MESSAGES.apiKey });
    expect(wyze.count(PATHS.login)).toBe(1);
  });

  it("rate limited: retryAfterSec and sign-in.md's message, not retried", async () => {
    wyze.rateLimit({ kind: "http", resetSec: 300, path: PATHS.login });
    const err = await failure(backend().login(fields(PLAIN)));
    expect(err.code).toBe("rate_limited");
    expect(err.detail?.retryAfterSec).toBe(300);
    expect(err.message).toBe("Wyze is limiting sign-in attempts. Try again in 5m.");
    expect(wyze.count(PATHS.login)).toBe(1);
  });

  it("a rate limit on the code keeps the sign-in waiting", async () => {
    const b = backend();
    await b.login(fields(TOTP));
    wyze.rateLimit({ kind: "code", resetSec: 45, path: PATHS.login, header: "retry-after" });
    const err = await failure(b.verify?.(TOTP.code) as Promise<void>);
    expect(err).toMatchObject({ code: "rate_limited", message: "Wyze is limiting sign-in attempts. Try again in 45s." });
    expect(await b.status()).toMatchObject({ pending: true });
  });

  it("is never retried after a server error or a dropped connection", async () => {
    for (const kind of ["500", "drop"] as const) {
      const before = wyze.count(PATHS.login);
      wyze.failNext({ kind, path: PATHS.login });
      const err = await failure(backend().login(fields(PLAIN)));
      expect(["brand_error", "network_error"]).toContain(err.code);
      expect(wyze.count(PATHS.login) - before).toBe(1);
    }
  });

  it("a failed code (other than wrong) drops the waiting sign-in", async () => {
    const b = backend();
    await b.login(fields(TOTP));
    wyze.failNext({ kind: "500", path: PATHS.login });
    await failure(b.verify?.(TOTP.code) as Promise<void>);
    expect(await b.status()).toMatchObject({ pending: false, signedIn: false });
  });
});

describe("session", () => {
  it("a restart stays signed in from the stored tokens and refreshes them", async () => {
    const s = store();
    await backend(s).login(fields(PLAIN));
    const first = (s.data as WyzeStored).tokens;

    wyze.expireAccessTokens();
    const again = backend(s);
    expect(await again.status()).toMatchObject({ signedIn: true, account: PLAIN.email });
    expect(await again.accountInfo?.()).toMatchObject({ name: "Plain Example" });
    expect(wyze.count(PATHS.refresh)).toBe(1);
    expect(wyze.count(PATHS.login)).toBe(1);
    expect((s.data as WyzeStored).tokens?.accessToken).not.toBe(first?.accessToken);
  });

  it("a refused refresh ends the session", async () => {
    const s = store();
    await backend(s).login(fields(PLAIN));
    wyze.expireAccessTokens();
    wyze.revokeRefreshTokens();
    const again = backend(s);
    expect((await failure(again.accountInfo?.() as Promise<unknown>)).code).toBe("not_signed_in");
    expect(await again.status()).toMatchObject({ signedIn: false });
  });

  it("logout clears the stored section and ends the session", async () => {
    const s = store();
    const b = backend(s);
    await b.login(fields(PLAIN));
    await b.logout();
    expect(s.data).toBeNull();
    expect(await b.status()).toMatchObject({ signedIn: false, account: null, keyIdLast4: null, since: null });
    expect((await failure(b.accountInfo?.() as Promise<unknown>)).code).toBe("not_signed_in");
    // A sign-out before any sign-in also works, and makes no request.
    const before = wyze.requests.length;
    const fresh = store();
    await backend(fresh).logout();
    expect(fresh.data).toBeNull();
    expect(wyze.requests.length).toBe(before);
  });

  it("a sign-out sent while a sign-in is in flight has the last word", async () => {
    const s = store();
    const b = backend(s);
    const login = b.login(fields(PLAIN));
    const logout = b.logout();
    await Promise.all([login, logout]);
    expect(s.data).toBeNull();
    expect(await b.status()).toMatchObject({ signedIn: false, pending: false });
  });

  it("logout drops a waiting sign-in", async () => {
    const b = backend();
    await b.login(fields(TOTP));
    await b.logout();
    expect(await b.status()).toMatchObject({ pending: false });
  });

  it("status reads the section only: no request to Wyze", async () => {
    await backend().status();
    expect(wyze.requests).toHaveLength(0);
  });
});

describe("through engine.execute", () => {
  it("auth.login.start, auth.login.verify, account.get and auth.logout", async () => {
    const s = store();
    const engine = createEngine({ backends: [backend(s)], surface: "cli" });
    const start = await runOk<LoginOutcome>("auth.login.start", { brand: "wyze", fields: fields(TOTP) }, engine);
    expect(start).toEqual({ brand: "wyze", state: "needs_verification", hint: HINTS.totp, offered: ["totp"] });
    expect((await runErr("auth.login.verify", { brand: "wyze", code: "000000" }, engine)).message).toBe(MESSAGES.code);
    expect(await runOk<LoginOutcome>("auth.login.verify", { brand: "wyze", code: TOTP.code }, engine)).toEqual({ brand: "wyze", state: "signed_in", account: TOTP.email });
    seen.push(start);

    const accounts = await runOk<AccountSummary[]>("account.get", {}, engine);
    expect(accounts).toEqual([expect.objectContaining({ brand: "wyze", signedIn: true, email: TOTP.email, name: "Totp Example", plan: CAM_PLUS })]);
    expect(accounts[0]?.cameras).toBeGreaterThan(0);
    seen.push(accounts);

    const out = await runOk<BrandStatus>("auth.logout", { brand: "wyze" }, engine);
    expect(out).toMatchObject({ brand: "wyze", signedIn: false });
    // Only the camera id key stays, so ids and their settings survive a sign-out.
    expect(s.data).toEqual({ idKey: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await runOk("camera.list", {}, engine)).toEqual([]);
  });

  it("wrong password and rate limits come back as plain errors", async () => {
    const engine = createEngine({ backends: [backend()], surface: "cli" });
    const wrong = await runErr("auth.login.start", { brand: "wyze", fields: fields(PLAIN, { password: "fake-wrong-password" }) }, engine);
    expect(wrong).toMatchObject({ code: "brand_error", message: MESSAGES.credentials });
    wyze.rateLimit({ kind: "http", resetSec: 90, path: PATHS.login });
    const limited = await runErr("auth.login.start", { brand: "wyze", fields: fields(PLAIN) }, engine);
    expect(limited).toMatchObject({ code: "rate_limited", message: "Wyze is limiting sign-in attempts. Try again in 2m." });
    seen.push(wrong, limited);
  });
});

describe("secrets", () => {
  it("no stored section ever held the password, and no result, error or log holds a secret", async () => {
    // Every save from a full run, with and without a code.
    const s = store();
    const b = backend(s);
    await b.login(fields(PLAIN));
    await b.login(fields(SMS));
    await b.verify?.(SMS.code);
    for (const saved of s.saves) {
      const text = JSON.stringify(saved);
      for (const a of [PLAIN, SMS]) {
        expect(text).not.toContain(a.password);
        expect(text).not.toContain(hashPassword(a.password));
      }
      expect(Object.keys(saved)).not.toContain("password");
    }

    for (const t of wyze.issued) secrets.add(t);
    const text = JSON.stringify([...seen.map((v) => (v instanceof Error ? { ...(v as BackendError), message: v.message } : v)), ...logs]);
    for (const secret of secrets) if (secret.length >= 6) expect(text, "a secret leaked").not.toContain(secret);
  });
});
