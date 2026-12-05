import { describe, expect, it } from "vitest";
import { createDemoBackend, DEMO_ACCOUNT } from "../demo";
import { createEngine } from "../engine";
import type { AuthStatus } from "../model";
import { demoEngine, run, runErr, runOk } from "./testkit";

describe("auth.status", () => {
  it("shows the demo account in demo mode", async () => {
    const res = await runOk<AuthStatus>("auth.status");
    expect(res).toMatchObject({ demo: true, signedIn: true });
    expect(res.brands).toEqual([expect.objectContaining({ brand: "demo", signedIn: true, account: DEMO_ACCOUNT.email, keyIdLast4: null, storage: "memory" })]);
    expect(res.message).toMatch(/^Demo mode: signed in/);
  });

  it("says so when the demo account is signed out", async () => {
    const res = await runOk<AuthStatus>("auth.status", {}, demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) }));
    expect(res).toMatchObject({ demo: true, signedIn: false, message: "Demo mode: signed out of the demo account." });
  });

  it("says so when no brand is set up", async () => {
    const engine = createEngine({ backends: [], surface: "cli" });
    expect(await runOk<AuthStatus>("auth.status", {}, engine)).toEqual({ demo: false, signedIn: false, brands: [], message: "No camera brand is set up yet." });
  });

  it("is offered in the window and the CLI, never MCP", async () => {
    expect((await run("auth.status", {}, demoEngine({ surface: "cli" }))).ok).toBe(true);
    expect((await runErr("auth.status", {}, demoEngine({ surface: "mcp" }))).code).toBe("unknown_command");
  });

  it("answers bad_params for any param", async () => {
    expect((await runErr("auth.status", { brand: "demo" })).code).toBe("bad_params");
  });
});

// ---------------------------------------------------------------------------
// Sign-in and sign-out (M3.2) on the demo backend.

import type { Backend } from "../backend";
import { type AuditEntry, auditHook, redactParams } from "../audit";
import { BRANDS } from "../brands";
import { DEMO_CODE, DEMO_SETUP } from "../demo/backend";
import { BackendError } from "../errors";
import type { BrandStatus, Camera, HostEvent, LoginOutcome } from "../model";

const FIELDS = { email: "demo@example.com", password: "Pa55word!secret", keyId: "key-id-1234abcd", apiKey: "api-key-0123456789" };
const CODE_FIELDS = { ...FIELDS, email: "demo+code@example.com" };
const signedOut = () => demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) });

/** A minimal backend for a brand that is not the demo. */
function stubBackend(over: Partial<Backend>): Backend {
  let signedIn = false;
  return {
    brand: "stub",
    label: "Stub",
    setup: { kind: "account", fields: [{ name: "user", label: "User", secret: false }, { name: "pin", label: "PIN", secret: true }], secondFactor: false },
    capabilities: [],
    login: async () => {
      signedIn = true;
      return { state: "signed_in" };
    },
    logout: async () => {
      signedIn = false;
    },
    status: async (): Promise<BrandStatus> => ({ brand: "stub", signedIn, pending: false, account: signedIn ? "stub user" : null, keyIdLast4: null, since: null, storage: "memory" }),
    cameras: async () => [],
    sources: async () => [],
    ...over,
  };
}
const stubEngine = (b: Backend) => createEngine({ backends: [b], surface: "ui" });

describe("auth.login.start", () => {
  it("signs in to the demo account from signed_out with any password", async () => {
    const engine = signedOut();
    const events: HostEvent[] = [];
    engine.onEvent((e) => events.push(e));
    expect(await runOk<Camera[]>("camera.list", {}, engine)).toEqual([]);
    const res = await runOk<LoginOutcome>("auth.login.start", { brand: "demo", fields: FIELDS }, engine);
    expect(res).toEqual({ brand: "demo", state: "signed_in", account: DEMO_ACCOUNT.email });
    expect(events).toContainEqual({ type: "session.changed", brand: "demo", state: "signed_in", storage: "memory" });
    expect((await runOk<Camera[]>("camera.list", {}, engine)).length).toBeGreaterThan(0);
    const status = await runOk<AuthStatus>("auth.status", {}, engine);
    expect(status.brands[0]).toMatchObject({ signedIn: true, pending: false, keyIdLast4: "abcd" });
  });

  it("answers needs_verification when the email asks for a code", async () => {
    const engine = signedOut();
    const res = await runOk<LoginOutcome>("auth.login.start", { brand: "demo", fields: CODE_FIELDS }, engine);
    expect(res).toEqual({ brand: "demo", state: "needs_verification", hint: expect.any(String), offered: ["totp"] });
    expect((await runOk<AuthStatus>("auth.status", {}, engine)).brands[0]).toMatchObject({ signedIn: false, pending: true });
    expect(await runOk<Camera[]>("camera.list", {}, engine)).toEqual([]);
  });

  it("answers bad_params for a missing, blank or unknown field, an unknown brand, or a non-string", async () => {
    const missing = await runErr("auth.login.start", { brand: "demo", fields: { email: "demo@example.com", keyId: "k", apiKey: "a" } }, signedOut());
    expect(missing).toMatchObject({ code: "bad_params", message: "Demo sign-in needs Password." });
    expect((await runErr("auth.login.start", { brand: "demo", fields: { ...FIELDS, password: "   " } }, signedOut())).code).toBe("bad_params");
    const extra = await runErr("auth.login.start", { brand: "demo", fields: { ...FIELDS, token: "x" } }, signedOut());
    expect(extra).toMatchObject({ code: "bad_params", message: "Demo sign-in does not take token." });
    expect((await runErr("auth.login.start", { brand: "nope", fields: FIELDS }, signedOut())).code).toBe("bad_params");
    expect((await runErr("auth.login.start", { brand: "demo", fields: { ...FIELDS, password: 1234 } }, signedOut())).code).toBe("bad_params");
    expect((await runErr("auth.login.start", { fields: FIELDS }, signedOut())).code).toBe("bad_params");
  });

  it("never puts a secret value in a bad_params error", async () => {
    const err = await runErr("auth.login.start", { brand: "demo", fields: { ...FIELDS, email: "", other: FIELDS.password } }, signedOut());
    expect(JSON.stringify(err)).not.toContain(FIELDS.password);
  });

  it("answers not_supported for a brand added camera by camera", async () => {
    const b = stubBackend({ setup: { kind: "per_camera", fields: [] } });
    expect((await runErr("auth.login.start", { brand: "stub", fields: {} }, stubEngine(b))).code).toBe("not_supported");
  });

  it("scrubs a brand failure that repeats a secret value", async () => {
    const b = stubBackend({
      login: async (f) => {
        throw new BackendError("brand_error", `Bad PIN ${f.pin}`, { brand: "stub", brandCode: String(f.pin) });
      },
    });
    const err = await runErr("auth.login.start", { brand: "stub", fields: { user: "u", pin: "secret-pin-9" } }, stubEngine(b));
    expect(err).toEqual({ code: "brand_error", message: "Stub did not accept the sign-in.", detail: { brand: "stub" } });
  });

  it("scrubs a secret that JSON escapes in the detail", async () => {
    const pin = 'a"b\\c-secret';
    const b = stubBackend({
      login: async () => {
        throw new BackendError("brand_error", "Refused.", { brand: "stub", brandCode: pin });
      },
    });
    const err = await runErr("auth.login.start", { brand: "stub", fields: { user: "u", pin } }, stubEngine(b));
    expect(err.message).toBe("Stub did not accept the sign-in.");
    expect(JSON.stringify(err)).not.toContain("secret");
  });

  it("keeps a brand failure that holds no secret, with its code and detail", async () => {
    const b = stubBackend({
      login: async () => {
        throw new BackendError("rate_limited", "Stub is limiting sign-in attempts. Try again in 5m.", { retryAfterSec: 300 });
      },
    });
    expect(await runErr("auth.login.start", { brand: "stub", fields: { user: "u", pin: "secret-pin-9" } }, stubEngine(b))).toEqual({
      code: "rate_limited",
      message: "Stub is limiting sign-in attempts. Try again in 5m.",
      detail: { retryAfterSec: 300 },
    });
  });

  it("is offered in the window and the CLI, never MCP", async () => {
    expect((await run("auth.login.start", { brand: "demo", fields: FIELDS }, demoEngine({ surface: "cli" }))).ok).toBe(true);
    for (const id of ["auth.login.start", "auth.login.verify", "auth.logout"]) {
      expect((await runErr(id, { brand: "demo" }, demoEngine({ surface: "mcp" }))).code).toBe("unknown_command");
    }
  });
});

describe("auth.login.verify", () => {
  it("finishes a sign-in with the demo code", async () => {
    const engine = signedOut();
    await runOk("auth.login.start", { brand: "demo", fields: CODE_FIELDS }, engine);
    expect(await runOk<LoginOutcome>("auth.login.verify", { brand: "demo", code: ` ${DEMO_CODE} ` }, engine)).toEqual({
      brand: "demo",
      state: "signed_in",
      account: DEMO_ACCOUNT.email,
    });
    expect((await runOk<AuthStatus>("auth.status", {}, engine)).brands[0]).toMatchObject({ signedIn: true, pending: false });
  });

  it("refuses a wrong code and stays waiting for the right one", async () => {
    const engine = signedOut();
    await runOk("auth.login.start", { brand: "demo", fields: CODE_FIELDS }, engine);
    const err = await runErr("auth.login.verify", { brand: "demo", code: "000000" }, engine);
    expect(err).toMatchObject({ code: "brand_error", message: "That code is not right. Check it and try again." });
    expect((await runOk<AuthStatus>("auth.status", {}, engine)).brands[0]).toMatchObject({ signedIn: false, pending: true });
    expect((await run("auth.login.verify", { brand: "demo", code: DEMO_CODE }, engine)).ok).toBe(true);
  });

  it("answers bad_params with no code, or when no sign-in is waiting", async () => {
    expect((await runErr("auth.login.verify", { brand: "demo" }, signedOut())).code).toBe("bad_params");
    expect((await runErr("auth.login.verify", { brand: "demo", code: "  " }, signedOut())).code).toBe("bad_params");
    expect((await runErr("auth.login.verify", { brand: "demo", code: DEMO_CODE }, signedOut())).code).toBe("bad_params");
  });

  it("answers not_supported for a brand without a second factor", async () => {
    const err = await runErr("auth.login.verify", { brand: "stub", code: "123456" }, stubEngine(stubBackend({})));
    expect(err).toMatchObject({ code: "not_supported", message: "Stub sign-in never asks for a code." });
  });
});

describe("auth.logout", () => {
  it("signs out of the demo account and the cameras go away", async () => {
    const engine = demoEngine();
    const events: HostEvent[] = [];
    engine.onEvent((e) => events.push(e));
    await runOk("camera.list", {}, engine);
    const res = await runOk<BrandStatus>("auth.logout", { brand: "demo" }, engine);
    expect(res).toMatchObject({ brand: "demo", signedIn: false, pending: false, account: null, keyIdLast4: null });
    expect(events).toContainEqual({ type: "session.changed", brand: "demo", state: "signed_out", storage: "memory" });
    expect(await runOk<Camera[]>("camera.list", {}, engine)).toEqual([]);
  });

  it("drops a sign-in that was waiting for a code", async () => {
    const engine = signedOut();
    await runOk("auth.login.start", { brand: "demo", fields: CODE_FIELDS }, engine);
    await runOk("auth.logout", { brand: "demo" }, engine);
    expect((await runErr("auth.login.verify", { brand: "demo", code: DEMO_CODE }, engine)).code).toBe("bad_params");
  });

  it("answers bad_params without a brand or for an unknown one", async () => {
    expect((await runErr("auth.logout", {})).code).toBe("bad_params");
    expect((await runErr("auth.logout", { brand: "nope" })).code).toBe("bad_params");
  });
});

describe("sign-in and the audit log", () => {
  it("never writes a secret field or the code to the audit log", async () => {
    const lines: AuditEntry[] = [];
    const engine = createEngine({
      backends: [createDemoBackend({ scenario: "signed_out" })],
      surface: "cli",
      onExecuted: auditHook({ append: async (e) => void lines.push(e) }),
    });
    await runOk("auth.login.start", { brand: "demo", fields: CODE_FIELDS }, engine);
    await runErr("auth.login.verify", { brand: "demo", code: "000000" }, engine);
    await runOk("auth.login.verify", { brand: "demo", code: DEMO_CODE }, engine);
    await runErr("auth.login.start", { brand: "demo", fields: { ...FIELDS, password: "" } }, engine);
    await runOk("auth.logout", { brand: "demo" }, engine);
    expect(lines.map((l) => l.id)).toEqual(["auth.login.start", "auth.login.verify", "auth.login.verify", "auth.login.start", "auth.logout"]);
    const text = JSON.stringify(lines);
    for (const secret of [FIELDS.password, FIELDS.apiKey, FIELDS.keyId, DEMO_CODE, "000000"]) expect(text).not.toContain(secret);
    expect(lines[0]?.params).toMatchObject({ brand: "demo", fields: { email: CODE_FIELDS.email, password: "[removed]", apiKey: "[removed]" } });
  });

  it("removes every secret setup field of the demo and every registered brand", () => {
    for (const setup of [DEMO_SETUP, ...BRANDS.map((b) => b.create({ secrets: { load: async () => null, save: async () => "memory", clear: async () => {}, storage: async () => "memory" } }).setup)]) {
      for (const f of setup.fields.filter((x) => x.secret)) {
        expect(redactParams({ [f.name]: "planted" }), f.name).toEqual({ [f.name]: "[removed]" });
      }
    }
  });
});
