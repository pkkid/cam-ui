/**
 * Camera accounts and the sign-in dialog (M3.8): the section signed in and
 * out, each dialog step, each error, the rate-limit countdown and the
 * sign-out confirm. The flow runs on the demo engine through
 * `engine.execute`, as the dialog runs it; components render to static
 * markup (node, no DOM), with the base-ui dialog parts swapped for plain
 * elements since they need an open dialog around them.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { demoEngine, runOk } from "../../../../../core/commands/testkit";
import { createDemoBackend } from "../../../../../core/demo";
import type { ExecuteError } from "../../../../../core/errors";
import type { AccountSummary, AuthStatus, CameraView, LoginOutcome, SetupView } from "../../../../../core/model";
import {
  type AccountRow,
  accountRows,
  accountsSummary,
  canSignIn,
  CODE_LENGTH,
  codeLead,
  countdownText,
  formSteps,
  foundCameras,
  foundStatusText,
  foundSummary,
  loginProblem,
  MEMORY_ONLY,
  secondsLeft,
  signOutAsk,
  sinceText,
  verifyProblem,
} from "../logic";

vi.mock("~/components/ui/dialog", () => ({
  DialogTitle: ({ children, className }: { children: ReactNode; className?: string }) => createElement("h2", { className }, children),
  DialogDescription: ({ children, className }: { children: ReactNode; className?: string }) => createElement("p", { className }, children),
}));

// The router pulls in the shell (and its theme store, which needs a window); the dialog only calls navigate.
vi.mock("~/app/router", () => ({ navigate: () => {} }));

const { BrandRows } = await import("../AccountSection");
const { AccountStep, CamerasStep, CodeStep, KeyStep } = await import("./steps");
const { SetupForm } = await import("./SetupForm");

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const text = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const noop = () => {};

const WYZE_SETUP: SetupView = {
  kind: "account",
  fields: [
    { name: "email", label: "Email", masked: false },
    { name: "password", label: "Password", masked: true },
    { name: "keyId", label: "Key ID", masked: false },
    { name: "apiKey", label: "API Key", masked: true },
  ],
  secondFactor: true,
};
const OTHER_SETUP: SetupView = { kind: "account", fields: [{ name: "host", label: "Host", masked: false, hint: "The NVR's address" }, { name: "token", label: "Token", masked: true }], secondFactor: false };

const signedOut = () => demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) });

async function rowsOf(engine: ReturnType<typeof demoEngine>): Promise<AccountRow[]> {
  return accountRows(await runOk<AccountSummary[]>("account.get", {}, engine), await runOk<AuthStatus>("auth.status", {}, engine));
}

const FIELDS = { email: "alex@example.com", password: "pw", keyId: "0c7d3b52-1a8e55c03f9a", apiKey: "key" };
const err = (code: ExecuteError["code"], message: string, detail?: ExecuteError["detail"]): ExecuteError => ({ code, message, detail });

describe("Camera accounts section", () => {
  it("lists a signed-out brand with Sign in…", async () => {
    const [row] = await rowsOf(signedOut());
    expect(row).toMatchObject({ brand: "demo", signedIn: false, setup: { kind: "account" } });
    const out = text(html(createElement(BrandRows, { row: row as AccountRow, onSignIn: noop, onSignOut: noop })));
    expect(out).toContain("Not signed in");
    expect(out).toContain("Sign in…");
    expect(out).not.toContain("Sign out");
    expect(out).not.toContain("Email");
    expect(accountsSummary([row as AccountRow])).toBe("Not signed in to Demo");
  });

  it("shows a signed-in brand's email, key id last 4, since, plan and Sign out…", async () => {
    const engine = signedOut();
    await runOk("auth.login.start", { brand: "demo", fields: FIELDS }, engine);
    const [row] = await rowsOf(engine);
    expect(row).toMatchObject({ signedIn: true, email: "demo@example.com", keyIdLast4: "c03f9a".slice(-4) });
    const markup = html(createElement(BrandRows, { row: row as AccountRow, onSignIn: noop, onSignOut: noop }));
    const out = text(markup);
    for (const s of ["Signed in · 7 cameras", "Sign out…", "Email", "demo@example.com", "API key ID", "…3f9a", "Signed in since", "Plan"]) expect(out).toContain(s);
    expect(markup).toMatch(/font-mono[^>]*>…3f9a/);
    expect(out).not.toContain("Sign in…");
    expect(accountsSummary([row as AccountRow])).toBe("Demo signed in · 7 cameras");
  });

  it("leaves the key id row out when the brand has none", () => {
    const row: AccountRow = { brand: "x", label: "X", signedIn: true, pending: false, email: "a@b.c", name: null, plan: null, cameras: 1, keyIdLast4: null, since: null, storage: "memory", setup: WYZE_SETUP };
    const out = text(html(createElement(BrandRows, { row, onSignIn: noop, onSignOut: noop })));
    expect(out).toContain("Signed in · 1 camera");
    expect(out).not.toContain("API key ID");
  });

  it("offers no Sign in… for a brand added camera by camera", () => {
    const row: AccountRow = { brand: "x", label: "X", signedIn: false, pending: false, email: null, name: null, plan: null, cameras: 0, keyIdLast4: null, since: null, storage: null, setup: { kind: "per_camera", fields: [], secondFactor: false } };
    expect(canSignIn(row.setup)).toBe(false);
    expect(text(html(createElement(BrandRows, { row, onSignIn: noop, onSignOut: noop })))).not.toContain("Sign in…");
  });

  it("asks before signing out, saying the camera keys are forgotten", () => {
    const ask = signOutAsk("Wyze");
    expect(ask.title).toBe("Sign out of Wyze?");
    expect(ask.message).toMatch(/camera keys are forgotten on this computer/);
    expect(ask.confirmLabel).toBe("Sign out");
  });

  it("signs out through auth.logout, and the section shows the brand signed out", async () => {
    const engine = signedOut();
    await runOk("auth.login.start", { brand: "demo", fields: FIELDS }, engine);
    await runOk("auth.logout", { brand: "demo" }, engine);
    const [row] = await rowsOf(engine);
    expect(row?.signedIn).toBe(false);
  });

  it("dates the session", () => {
    expect(sinceText("2026-12-05T14:00:00Z", "UTC")).toBe("Dec 5, 2026");
    expect(sinceText(null)).toBe("-");
    expect(sinceText("nope")).toBe("-");
  });
});

describe("Sign-in steps", () => {
  it("splits an API key setup into account and key steps; any other brand gets one form", () => {
    expect(formSteps(WYZE_SETUP).map((s) => s.map((f) => f.name))).toEqual([["email", "password"], ["keyId", "apiKey"]]);
    expect(formSteps(OTHER_SETUP).map((s) => s.map((f) => f.name))).toEqual([["host", "token"]]);
    expect(formSteps({ kind: "per_camera", fields: [], secondFactor: false })).toEqual([]);
  });

  it("step 1: Sign in to <brand>, email and a masked password", () => {
    const [account] = formSteps(WYZE_SETUP);
    const markup = html(createElement(AccountStep, { label: "Wyze", keyed: true, fields: account ?? [], values: {}, onChange: noop, busy: false, error: null, waiting: null }));
    expect(text(markup)).toContain("Sign in to Wyze");
    expect(markup).toMatch(/name="email"[^>]*type="email"|type="email"[^>]*name="email"/);
    expect(markup).toMatch(/type="password"/);
    expect(markup).toContain('aria-label="Show Password"');
    expect(markup).not.toContain("keyId");
  });

  it("step 2: the API key, why, and the developer console link", () => {
    const [, keys] = formSteps(WYZE_SETUP);
    const markup = html(createElement(KeyStep, { label: "Wyze", fields: keys ?? [], values: {}, onChange: noop, busy: false, error: null, waiting: null, onBack: noop }));
    const out = text(markup);
    expect(out).toContain("Add your Wyze API key");
    expect(out).toContain("Wyze requires a personal API key");
    expect(out).toContain("Get a key from Wyze");
    expect(out).toContain("Back");
    expect(markup).toContain('href="https://developer-api-console.wyze.com"');
    expect(markup).toContain('target="_blank"');
    expect(out).toContain("never stored");
  });

  it("a generic brand's form shows its labels and hints", () => {
    const [only] = formSteps(OTHER_SETUP);
    const out = text(html(createElement(AccountStep, { label: "Other", keyed: false, fields: only ?? [], values: {}, onChange: noop, busy: false, error: null, waiting: null })));
    expect(out).toContain("Sign in to Other");
    expect(out).toContain("Host");
    expect(out).toContain("The NVR's address");
    expect(out).not.toContain("API key");
  });

  it("step 3: six code boxes and where the code comes from", () => {
    const markup = html(
      createElement(CodeStep, {
        lead: codeLead("Wyze", ["totp"], null),
        digits: Array(CODE_LENGTH).fill(""),
        onDigits: noop,
        onSubmit: noop,
        onBack: noop,
        busy: false,
        error: null,
        wrong: false,
        waiting: null,
        sandboxHint: "Demo mode: no code is sent. Enter 123456.",
      }),
    );
    expect(markup.match(/aria-label="Digit \d"/g)).toHaveLength(6);
    expect(text(markup)).toContain("Enter your code");
    expect(text(markup)).toContain("from your authenticator app");
    expect(codeLead("Wyze", ["sms"], null)).toContain("sent to your phone");
    expect(codeLead("Wyze", ["sms"], "***-***-1234")).toContain("sent to ***-***-1234");
    expect(codeLead("Wyze", ["email"], null)).toContain("sent to your email");
  });

  it("step 4: Cameras found, with each camera's status and the memory-only notice", () => {
    const cameras = foundCameras({
      cameras: [
        { id: "a", name: "Front door", modelName: "Video Doorbell v2", status: "local" },
        { id: "b", name: "Driveway", modelName: "Cam v4", status: "cloud" },
        { id: "c", name: "Side gate", modelName: "Battery Cam Pro", status: "not_supported" },
      ],
    });
    const out = text(html(createElement(CamerasStep, { label: "Wyze", cameras, loading: false, error: null, memoryOnly: true })));
    for (const s of ["3 cameras found", "2 are ready.", "Front door", "Ready, local", "Ready, through Wyze", "Side gate", "Not supported", MEMORY_ONLY]) expect(out).toContain(s);
    expect(text(html(createElement(CamerasStep, { label: "Wyze", cameras: null, loading: true, error: null, memoryOnly: false })))).toContain("Finding your cameras");
  });

  it("reads Cameras found from camera.import on the demo engine, with models from camera.list", async () => {
    const engine = signedOut();
    await runOk("auth.login.start", { brand: "demo", fields: FIELDS }, engine);
    const imported = await runOk<unknown>("camera.import", { brand: "demo" }, engine);
    const list = await runOk<CameraView[]>("camera.list", {}, engine);
    const found = foundCameras(imported, new Map(list.map((c) => [c.id, c.modelName])));
    expect(found).toHaveLength(list.length);
    expect(found.every((c) => c.model !== "" && c.id !== "")).toBe(true);
    expect(foundCameras({ cameras: [{ camera: "a", name: "A", ready: true, status: "Ready, local" }] })[0]).toMatchObject({ status: "local" });
    expect(foundCameras({ cameras: [{ camera: "b", name: "B", ready: false, status: "Not supported" }] })[0]).toMatchObject({ status: "not_supported" });
    const missing = foundCameras({ cameras: [{ camera: "c", name: "C", ready: false, status: "Missing connection details" }] })[0];
    expect(missing).toMatchObject({ status: "not_supported", text: "Missing connection details" });
    expect(foundStatusText(missing?.status ?? "ready", "Wyze", missing?.text)).toBe("Missing connection details");
  });

  it("reads Cameras found from camera.list's CameraView too, a camera with no stream path being not supported", async () => {
    const engine = signedOut();
    await runOk("auth.login.start", { brand: "demo", fields: FIELDS }, engine);
    const list = await runOk<CameraView[]>("camera.list", {}, engine);
    const found = foundCameras(list);
    expect(found).toHaveLength(list.length);
    expect(found[0]).toMatchObject({ name: list[0]?.displayName, model: list[0]?.modelName });
    expect(foundCameras([{ id: "x", name: "X", modelName: "M", path: { preferred: null, override: null } }])[0]?.status).toBe("not_supported");
    expect(foundStatusText("ready", "Demo")).toBe("Ready");
    expect(foundSummary([]).title).toBe("No cameras found");
    expect(foundSummary(found).lead).toMatch(/^All \d+ are ready\./);
  });
});

describe("Sign-in flow on the demo engine", () => {
  it("signs in from signed_out with any values", async () => {
    const engine = signedOut();
    const res = await runOk<LoginOutcome>("auth.login.start", { brand: "demo", fields: FIELDS }, engine);
    expect(res.state).toBe("signed_in");
  });

  it("asks for the code when the email has +code, and 123456 finishes it", async () => {
    const engine = signedOut();
    const res = await runOk<LoginOutcome>("auth.login.start", { brand: "demo", fields: { ...FIELDS, email: "alex+code@example.com" } }, engine);
    expect(res.state).toBe("needs_verification");
    const wrong = await engine.execute("auth.login.verify", { brand: "demo", code: "000000" });
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(verifyProblem(wrong.error, "Demo", 0)).toMatchObject({ wrong: true, message: "That code didn't work. Try the newest one." });
    expect((await runOk<LoginOutcome>("auth.login.verify", { brand: "demo", code: "123456" }, engine)).state).toBe("signed_in");
  });
});

describe("Sign-in errors", () => {
  it("a wrong email or password shows under the account fields, in the brand's words", () => {
    expect(loginProblem(err("brand_error", "Wyze says the email or password is wrong."), "Wyze", 2, 0)).toEqual({ step: 0, message: "Wyze says the email or password is wrong.", retryAt: null });
    expect(loginProblem(err("bad_params", "Demo sign-in needs Email.", { issues: [{ path: "fields.email", message: "Email is required" }] }), "Demo", 2, 0).step).toBe(0);
  });

  it("a rejected API key shows on the key step with the fixed words", () => {
    const want = "Wyze did not accept this API key. Check it in the developer console, or make a new one.";
    expect(loginProblem(err("brand_error", "Wyze rejected the API key."), "Wyze", 2, 0)).toEqual({ step: 1, message: want, retryAt: null });
    expect(loginProblem(err("bad_params", "x", { issues: [{ path: "fields.apiKey", message: "API Key is required" }] }), "Wyze", 2, 0)).toEqual({ step: 1, message: want, retryAt: null });
    // A one-step brand has no key step: the message stays its own.
    expect(loginProblem(err("brand_error", "Bad API key"), "Other", 1, 0)).toEqual({ step: 0, message: "Bad API key", retryAt: null });
  });

  it("a rate limit counts down from retryAfterSec, the button disabled until it ends", () => {
    const p = loginProblem(err("rate_limited", "slow down", { retryAfterSec: 300 }), "Wyze", 2, 1_000);
    expect(p).toEqual({ step: 1, message: "Wyze is limiting sign-in attempts.", retryAt: 301_000 });
    expect(secondsLeft(p.retryAt, 1_000)).toBe(300);
    expect(countdownText(300)).toBe("Try again in 5:00.");
    expect(countdownText(secondsLeft(p.retryAt, 2_000))).toBe("Try again in 4:59.");
    expect(secondsLeft(p.retryAt, 400_000)).toBe(0);
    expect(countdownText(0)).toBe("Try again now.");
    expect(verifyProblem(err("rate_limited", "x", { retryAfterSec: 10 }), "Wyze", 0)).toEqual({ message: "Wyze is limiting sign-in attempts.", retryAt: 10_000, wrong: false });
  });

  it("the form shows the error and the countdown together", () => {
    const [, keys] = formSteps(WYZE_SETUP);
    const out = text(
      html(createElement(KeyStep, { label: "Wyze", fields: keys ?? [], values: {}, onChange: noop, busy: false, error: "Wyze is limiting sign-in attempts.", waiting: countdownText(299), onBack: noop })),
    );
    expect(out).toContain("Wyze is limiting sign-in attempts. Try again in 4:59.");
  });

  it("keeps the countdown out of the alert, so a screen reader does not read it every second", () => {
    const [, keys] = formSteps(WYZE_SETUP);
    const markup = html(
      createElement(KeyStep, { label: "Wyze", fields: keys ?? [], values: {}, onChange: noop, busy: false, error: "Wyze is limiting sign-in attempts.", waiting: countdownText(299), onBack: noop }),
    );
    const alert = markup.match(/<p role="alert"[\s\S]*?<\/p>/)?.[0] ?? "";
    expect(alert).toContain("limiting");
    expect(alert).not.toContain("Try again");
    expect(markup).toMatch(/data-slot="countdown" aria-live="off"[^>]*>Try again in 4:59\./);
  });

  it("a network failure and a timed-out code have their own words", () => {
    expect(loginProblem(err("network_error", "fetch failed"), "Wyze", 2, 0).message).toBe("Could not reach Wyze. Check your connection and try again.");
    expect(verifyProblem(err("bad_params", "No Wyze sign-in is waiting for a code. Start with auth.login.start."), "Wyze", 0).message).toBe("This sign-in timed out. Go back and sign in again.");
  });

  it("a wrong code marks the boxes and says so", () => {
    const markup = html(
      createElement(CodeStep, {
        lead: "",
        digits: ["1", "2", "3", "4", "5", "6"],
        onDigits: noop,
        onSubmit: noop,
        onBack: noop,
        busy: false,
        error: "That code didn't work. Try the newest one.",
        wrong: true,
        waiting: null,
        sandboxHint: null,
      }),
    );
    expect(markup.match(/aria-invalid="true"/g)).toHaveLength(6);
    expect(text(markup)).toContain("That code didn't work. Try the newest one.");
  });
});

describe("SetupForm", () => {
  it("masks secret fields and never prefills a value", () => {
    const markup = html(createElement(SetupForm, { fields: WYZE_SETUP.fields, values: {}, onChange: noop }));
    expect(markup.match(/type="password"/g)).toHaveLength(2);
    expect(markup).not.toMatch(/value="[^"]+"/);
  });
});
