import { describe, expect, it } from "vitest";
import { createDemoBackend, DEMO_ACCOUNT } from "../demo";
import type { AccountSummary } from "../model";
import { setupView } from "./account";
import { demoEngine, runErr, runOk } from "./testkit";

const SETUP = setupView(createDemoBackend());

describe("account.get", () => {
  it("shows the demo account with its camera count", async () => {
    expect(await runOk<AccountSummary[]>("account.get")).toEqual([
      { brand: "demo", label: "Demo", signedIn: true, email: DEMO_ACCOUNT.email, name: DEMO_ACCOUNT.name, plan: null, cameras: 7, setup: SETUP },
    ]);
  });

  it("takes a brand", async () => {
    expect((await runOk<AccountSummary[]>("account.get", { brand: "demo" })).map((a) => a.brand)).toEqual(["demo"]);
  });

  it("lists a signed-out brand with nulls", async () => {
    const res = await runOk<AccountSummary[]>("account.get", {}, demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) }));
    expect(res).toEqual([{ brand: "demo", label: "Demo", signedIn: false, email: null, name: null, plan: null, cameras: 0, setup: SETUP }]);
  });

  it("carries the brand's setup fields (names and labels), never a value", async () => {
    const [demo] = await runOk<AccountSummary[]>("account.get", {}, demoEngine({ backend: createDemoBackend({ scenario: "signed_out" }) }));
    expect(demo?.setup).toEqual({ kind: "account", secondFactor: true, fields: expect.arrayContaining([{ name: "apiKey", label: "API Key", masked: true }]) });
    // No field named like a secret, so the window's IPC check passes it (src/main/ipc.ts secretField).
    expect(JSON.stringify(demo?.setup)).not.toMatch(/"(secret|password|apiKey|keyId)":/);
  });

  it("counts no cameras for an empty account", async () => {
    const res = await runOk<AccountSummary[]>("account.get", {}, demoEngine({ backend: createDemoBackend({ scenario: "empty" }) }));
    expect(res[0]).toMatchObject({ signedIn: true, cameras: 0 });
  });

  it("answers bad_params for an unknown brand or a bad param", async () => {
    expect((await runErr("account.get", { brand: "nope" })).code).toBe("bad_params");
    expect((await runErr("account.get", { brand: "" })).code).toBe("bad_params");
    expect((await runErr("account.get", { email: "x" })).code).toBe("bad_params");
  });
});
