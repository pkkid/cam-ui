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
