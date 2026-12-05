/**
 * The no-account wall (NoBrandYet.tsx) and Re-import in Settings, Cameras
 * (M3.9), over real engines: the demo backend's `signed_out` scenario, a
 * live engine with no brand, and sign-out of the last account.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { demoEngine, runOk } from "../../../../core/commands/testkit";
import { createDemoBackend } from "../../../../core/demo";
import { createEngine, type Engine } from "../../../../core/engine";
import type { AccountSummary, AuthStatus } from "../../../../core/model";
import type { HostActions } from "../../../../core/spec";
import { reimportButton } from "~/features/settings/CamerasSection";
import { SETTINGS_SECTIONS } from "~/features/settings/logic";
import { ACCOUNTS_SECTION, demoAction, needsAccount } from "./NoBrandYet";

const signedOut = () => demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) });
const status = (engine: Engine) => runOk<AuthStatus>("auth.status", {}, engine);

describe("the no-account wall", () => {
  it("shows on the demo signed_out scenario, and not on the demo cameras", async () => {
    expect(needsAccount(await status(signedOut()))).toBe(true);
    expect(needsAccount(await status(demoEngine()))).toBe(false);
  });

  it("shows on a live window with no brand set up, and waits for auth.status before deciding", async () => {
    expect(needsAccount(await status(createEngine({ backends: [], host: { demo: false } })))).toBe(true);
    expect(needsAccount(undefined)).toBe(false);
  });

  it("Open Settings goes to the Camera accounts section", () => {
    expect((SETTINGS_SECTIONS as readonly string[]).includes(ACCOUNTS_SECTION)).toBe(true);
    // The router pulls in DOM modules, so the wall's navigation is checked in its source.
    const wall = readFileSync(new URL("../wall/WallView.tsx", import.meta.url), "utf8");
    expect(wall).toContain('onOpenSettings={() => navigate(pathFor("settings", { section: ACCOUNTS_SECTION }))}');
  });

  it("Just looking? in demo signed_out brings the demo cameras back, and the wall leaves the empty state", async () => {
    const engine = signedOut();
    const action = demoAction(await status(engine));
    expect(action).toEqual({ label: "Load the demo cameras", id: "demo.scenario.set", params: { scenario: "default" } });
    await runOk(action.id, action.params, engine);
    expect(needsAccount(await status(engine))).toBe(false);
    expect((await runOk<unknown[]>("camera.list", {}, engine)).length).toBeGreaterThan(0);
  });

  it("Just looking? outside demo mode restarts in demo mode", async () => {
    const calls: boolean[] = [];
    const actions: HostActions = { relaunch: { demo: async (enabled) => void calls.push(enabled) } };
    const engine = createEngine({ backends: [], surface: "ui", host: { demo: false, actions } });
    const action = demoAction(await status(engine));
    expect(action).toEqual({ label: "Try demo mode", id: "app.demo.set", params: { enabled: true } });
    expect(await runOk(action.id, action.params, engine)).toEqual({ demo: true, restarting: true });
    expect(calls).toEqual([true]);
  });

  it("comes back after signing out of the last account", async () => {
    const engine = demoEngine();
    expect(needsAccount(await status(engine))).toBe(false);
    await runOk("auth.logout", { brand: "demo" }, engine);
    expect(needsAccount(await status(engine))).toBe(true);
  });
});

describe("Re-import in Settings, Cameras", () => {
  const account = (over: Partial<AccountSummary>): AccountSummary => ({ brand: "wyze", label: "Wyze", signedIn: true, email: null, name: null, plan: null, cameras: 0, ...over });

  it("names the one signed-in brand from its account, and is brand neutral otherwise", () => {
    expect(reimportButton([account({})], true)).toEqual({ label: "Re-import from Wyze", params: { brand: "wyze" }, blocked: null });
    expect(reimportButton([account({}), account({ brand: "other", label: "Other" })], true)).toEqual({ label: "Re-import cameras", params: {}, blocked: null });
    expect(reimportButton([account({}), account({ brand: "other", label: "Other", signedIn: false })], true).label).toBe("Re-import from Wyze");
  });

  it("is blocked while nothing is signed in, or while the engine does not offer camera.import", () => {
    expect(reimportButton([account({ signedIn: false })], true).blocked).toBe("Sign in to a camera account first");
    expect(reimportButton(undefined, true).blocked).toBe("Sign in to a camera account first");
    expect(reimportButton([account({})], false).blocked).toMatch(/^Re-importing cameras comes in/);
  });

  it("on the demo account reads Re-import from Demo, and runs camera.import when the engine offers it", async () => {
    const engine = demoEngine();
    const offered = engine.commands().some((c) => c.id === "camera.import");
    const button = reimportButton(await runOk<AccountSummary[]>("account.get", {}, engine), offered);
    expect(button.label).toBe("Re-import from Demo");
    const res = await engine.execute("camera.import", button.params);
    // camera.import arrives with M3.7; until then the button is blocked and the engine answers unknown_command.
    if (offered) expect(res.ok).toBe(true);
    else expect(res).toMatchObject({ ok: false, error: { code: "unknown_command" } });
  });
});
