/**
 * The dev launcher's fake guard (M5's near miss): a `--fake` flow without
 * the fake's loopback origin stops before Electron, the command or any
 * request starts. Nothing here reaches Wyze: the launcher runs only with
 * refused arguments, and the `--fake` path gets an injected fake and spawn.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it, vi } from "vitest";

const SCRIPT = resolve(__dirname, "cam-ui-dev.mjs");

type Dev = {
  isFakeOrigin: (origin: unknown) => boolean;
  fakeRefusal: (o: { args: string[]; env: Record<string, string | undefined>; readText?: (path: string) => string }) => string | null;
  fakePlan: (o: { origin: unknown; env: Record<string, string | undefined>; tmp: string }) => { env: Record<string, string>; userDataDir: string };
  fakeDev: (args: string[], deps: Record<string, unknown>) => Promise<void>;
};
const dev = async () => (await import(/* @vite-ignore */ pathToFileURL(SCRIPT).href)) as Dev;

const FAKE_SIGN_IN = JSON.stringify({ email: "plain@example.com", password: "fake-password-plain", keyId: "fake-keyid-00000000-plain", apiKey: "fake-apikey-plain-0123456789abcdef" });

/** The env a worker's shell might have: no fake origin, no demo flag. */
const bareEnv = () => {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.CAM_UI_FAKE_ORIGIN;
  delete env.CAM_UI_DEMO;
  return env;
};

describe("isFakeOrigin", () => {
  it("accepts only plain http on a loopback host with a port", async () => {
    const { isFakeOrigin } = await dev();
    for (const ok of ["http://127.0.0.1:41234", "http://localhost:5000", "http://[::1]:8080", "http://127.0.0.1:41234/"]) expect(isFakeOrigin(ok), ok).toBe(true);
    for (const bad of [undefined, null, "", "127.0.0.1:41234", "http://127.0.0.1", "https://127.0.0.1:443", "https://api.wyzecam.com", "http://api.wyzecam.com:80", "http://10.0.0.5:8080", "http://127.0.0.1:41234/app", "http://u:p@127.0.0.1:1", "http://127.0.0.1:41234/planted-secret/..", "http://127.0.0.1:41234/?", "http://127.0.0.1:41234#x", " http://127.0.0.1:41234"]) {
      expect(isFakeOrigin(bad), String(bad)).toBe(false);
    }
  });
});

describe("fakeRefusal", () => {
  it("refuses a CLI run that names the fake without CAM_UI_FAKE_ORIGIN", async () => {
    const { fakeRefusal } = await dev();
    const env = bareEnv();
    expect(fakeRefusal({ args: ["run", "auth.login.start", "--params", FAKE_SIGN_IN], env })).toMatch(/CAM_UI_FAKE_ORIGIN is not set/);
    expect(fakeRefusal({ args: ["run", "auth.login.start", `--params=${FAKE_SIGN_IN}`], env })).toMatch(/real Wyze/);
    expect(fakeRefusal({ args: ["login", "totp@example.com"], env })).not.toBeNull();
    expect(fakeRefusal({ args: ["run", "camera.list", "--fake"], env })).not.toBeNull();
    // `login` asks on the terminal, so it runs only against the fake.
    expect(fakeRefusal({ args: ["login", "wyze"], env })).toMatch(/`login` only against the fake/);
    expect(fakeRefusal({ args: ["--user-data-dir", "/x", "--format", "json", "login"], env })).not.toBeNull();
    expect(fakeRefusal({ args: ["login", "wyze"], env: { ...env, CAM_UI_FAKE_ORIGIN: "http://127.0.0.1:41234" } })).toBeNull();
    expect(fakeRefusal({ args: ["--demo", "login", "wyze"], env })).toBeNull();
    expect(fakeRefusal({ args: ["login", "wyze"], env: { ...env, CAM_UI_REAL_WYZE: "1" } })).toBeNull();
    // The opt-in is for a real account only: it never lets the fake's account through.
    expect(fakeRefusal({ args: ["login", "plain@example.com"], env: { ...env, CAM_UI_REAL_WYZE: "1" } })).not.toBeNull();
    expect(fakeRefusal({ args: ["--user-data-dir", "login", "run", "camera.list"], env })).toBeNull();
    // `--demo` as another flag's value is not demo mode, and `--` ends the flags.
    expect(fakeRefusal({ args: ["--out", "--demo", "login", "wyze"], env })).not.toBeNull();
    expect(fakeRefusal({ args: ["--format", "json", "--", "login"], env })).not.toBeNull();
    expect(fakeRefusal({ args: ["--", "--demo", "run", "auth.login.start", "--params", FAKE_SIGN_IN], env })).not.toBeNull();
    // Params from a file or a script name the fake too.
    const files: Record<string, string> = { "/x/params.json": FAKE_SIGN_IN, "/x/script.jsonl": `{"id":"auth.login.start","params":${FAKE_SIGN_IN}}\n` };
    const readText = (p: string) => files[p] ?? "";
    expect(fakeRefusal({ args: ["run", "auth.login.start", "--params", "@/x/params.json"], env, readText })).not.toBeNull();
    expect(fakeRefusal({ args: ["run", "/x/script.jsonl"], env, readText })).not.toBeNull();
  });

  it("lets other runs through: no fake named, a demo run, or the fake's origin set", async () => {
    const { fakeRefusal } = await dev();
    const env = bareEnv();
    expect(fakeRefusal({ args: ["run", "camera.list"], env })).toBeNull();
    expect(fakeRefusal({ args: ["--demo", "run", "auth.login.start", "--params", FAKE_SIGN_IN], env })).toBeNull();
    expect(fakeRefusal({ args: ["run", "auth.login.start", "--params", FAKE_SIGN_IN], env: { ...env, CAM_UI_DEMO: "1" } })).toBeNull();
    expect(fakeRefusal({ args: ["run", "auth.login.start", "--params", FAKE_SIGN_IN], env: { ...env, CAM_UI_FAKE_ORIGIN: "http://127.0.0.1:41234" } })).toBeNull();
  });

  it("refuses a CAM_UI_FAKE_ORIGIN that is not loopback, whatever the run", async () => {
    const { fakeRefusal } = await dev();
    expect(fakeRefusal({ args: ["run", "camera.list"], env: { ...bareEnv(), CAM_UI_FAKE_ORIGIN: "https://api.wyzecam.com" } })).toMatch(/not the fake's loopback origin/);
    // The rejected value is never echoed: it may hold a user, password or token.
    const said = fakeRefusal({ args: [], env: { ...bareEnv(), CAM_UI_FAKE_ORIGIN: "http://u:planted-secret@example.invalid:1/?token=planted-secret" } });
    expect(said).not.toBeNull();
    expect(said).not.toContain("planted-secret");
  });
});

describe("cam-ui-dev.mjs, run for real", () => {
  it("exits 2 before Electron starts when a sign-in names the fake and CAM_UI_FAKE_ORIGIN is unset", () => {
    const scratch = mkdtempSync(join(tmpdir(), "cam-ui-M6.11-dev-"));
    try {
      const params = join(scratch, "sign-in.json");
      writeFileSync(params, FAKE_SIGN_IN);
      for (const args of [
        ["run", "auth.login.start", "--params", FAKE_SIGN_IN],
        ["run", "auth.login.start", "--params", `@${params}`],
      ]) {
        const res = spawnSync(process.execPath, [SCRIPT, "--user-data-dir", scratch, ...args], { env: bareEnv() as NodeJS.ProcessEnv, encoding: "utf8", timeout: 20_000 });
        expect(res.status, res.stderr).toBe(2);
        expect(res.stderr).toMatch(/^cam-ui-dev: This run names the fake Wyze but CAM_UI_FAKE_ORIGIN is not set/);
        // Refused first: never got as far as looking for the build or starting Electron.
        expect(res.stderr).not.toMatch(/No build found|--cli hand-off/);
        expect(res.stdout).toBe("");
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe("fakePlan and --fake", () => {
  it("fakePlan throws without the fake's loopback origin", async () => {
    const { fakePlan } = await dev();
    for (const origin of [undefined, null, "", "https://api.wyzecam.com"]) expect(() => fakePlan({ origin, env: {}, tmp: "/tmp" })).toThrow(/no loopback origin/);
    expect(fakePlan({ origin: "http://127.0.0.1:41234", env: { CAM_UI_DEMO: "1" }, tmp: "/tmp" }).env).toMatchObject({ CAM_UI_FAKE_ORIGIN: "http://127.0.0.1:41234" });
  });

  it("a --fake run whose fake gave no origin stops the fake and never starts the command", async () => {
    const { fakeDev } = await dev();
    for (const origin of [undefined, "", "https://api.wyzecam.com"]) {
      const kill = vi.fn();
      const run = vi.fn();
      const start = vi.fn(async () => ({ origin, fake: { kill } }));
      await expect(fakeDev(["node", "-e", "fetch('https://api.wyzecam.com')"], { root: "/nowhere", env: bareEnv(), tmp: tmpdir(), start, run })).rejects.toThrow(/no loopback origin/);
      expect(start).toHaveBeenCalledOnce();
      expect(run).not.toHaveBeenCalled();
      expect(kill).toHaveBeenCalledOnce();
    }
  });
});
