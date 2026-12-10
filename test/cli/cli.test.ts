/**
 * CLI tests, ported from Mesh UI: build the CLI into a temp dir, spawn it as
 * a real process with `--demo` and a temp user data dir, and check formats,
 * exit codes, params sources and the script rules from
 * docs/architecture/cli-and-mcp.md. The built entry registers the test-only
 * commands and invented cameras below, so these tests do not move when the
 * real command areas and demo fixtures land.
 */

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { version } from "../../package.json";
import { type CliHost, nodeHost, runCli, ttyLineReader } from "../../src/cli";
import { createDemoBackend, type DemoBackend } from "../../src/core/demo";
import { DEMO_CODE } from "../../src/core/demo/backend";
import { loginEnvName } from "../../src/cli/run";
import { WYZE_SETUP } from "../../src/core/brands/wyze/backend";

const ROOT = resolve(__dirname, "../..");
const ENTRY = "virtual:cam-ui-cli-test";

/** Test-only commands, one per effect and error the CLI must handle. */
const ENTRY_SOURCE = `
import { z } from "zod";
import { cliMain, nodeHost } from ${JSON.stringify(join(ROOT, "src/cli/index.ts"))};
import { BackendError } from ${JSON.stringify(join(ROOT, "src/core/errors.ts"))};
import { cameraParam, defineCommand } from ${JSON.stringify(join(ROOT, "src/core/spec.ts"))};
import { createDemoBackend } from ${JSON.stringify(join(ROOT, "src/core/demo/index.ts"))};

// Two invented cameras: one with a siren, one video-only.
const camera = (id, name, capabilities) => ({ id, brand: "demo", name, model: "TEST_CAM", modelName: "Test Cam", firmware: null,
  online: true, on: true, lanIp: null, signalDbm: null, capabilities,
  settings: { motionDetection: null, notifications: null, nightVision: null, statusLight: null, flipped: null },
  path: { preferred: null, override: null }, thumbnailAt: null });
const demoBackend = () => ({ ...createDemoBackend(), capabilities: ["siren"],
  cameras: async () => [camera("cam_1", "Test Porch", ["siren"]), camera("cam_2", "Test Shed", [])] });

const rows = [
  { id: "cam_1", name: "Test Porch", online: true, kbps: 1400, fps: 20, capabilities: ["siren"] },
  { id: "cam_2", name: "Test Shed", online: false, kbps: null, fps: null, capabilities: [] },
];
const app = { scope: "app" };
const fail = (code) => async () => { throw new BackendError(code, "Test failure " + code + ".", code === "rate_limited" ? { retryAfterSec: 30 } : undefined); };

export const commands = [
  defineCommand({ ...app, id: "test.list", label: "List test rows", effect: "query", params: z.object({}), run: async () => rows }),
  defineCommand({ ...app, id: "test.nested", label: "List nested rows", effect: "query", params: z.object({}),
    run: async () => ({ note: "Two rows", rows, summary: { total: 2, online: 1, ids: ["a", "b", "c", "d", "e"] } }) }),
  defineCommand({ ...app, id: "test.echo", label: "Echo params", effect: "query",
    params: z.object({ value: z.string().optional() }), run: async (_c, p) => p }),
  defineCommand({ ...app, id: "test.secret", label: "Show secret", effect: "query", sensitive: "secret",
    params: z.object({}), run: async () => ({ account: "Test Account", apiKey: "hunter22" }) }),
  defineCommand({ ...app, id: "test.rename", label: "Rename test row", effect: "write",
    params: z.object({ name: z.string().min(1) }), run: async (_c, p) => ({ renamed: p.name }) }),
  defineCommand({ id: "test.siren", label: "Sound test siren", description: "Sounds the siren for about 30 seconds.",
    effect: "disruptive", needs: "siren", params: z.object({ camera: cameraParam }), run: async (c) => ({ siren: c.camera.name }) }),
  defineCommand({ ...app, id: "test.signed_out", label: "Needs session", effect: "query", params: z.object({}), run: fail("not_signed_in") }),
  defineCommand({ ...app, id: "test.limited", label: "Rate limited", effect: "query", params: z.object({}), run: fail("rate_limited") }),
  defineCommand({ ...app, id: "test.brand_down", label: "Brand error", effect: "query", params: z.object({}), run: fail("brand_error") }),
  defineCommand({ ...app, id: "test.offline", label: "Network error", effect: "query", params: z.object({}), run: fail("network_error") }),
  defineCommand({ ...app, id: "test.cam_offline", label: "Camera offline", effect: "query", params: z.object({}), run: fail("camera_offline") }),
  defineCommand({ ...app, id: "test.stream_down", label: "Stream error", effect: "query", params: z.object({}), run: fail("stream_error") }),
];

await cliMain(process.argv.slice(2), nodeHost({ commands, demoBackend }));
`;

const IDS = [
  "test.list",
  "test.nested",
  "test.echo",
  "test.secret",
  "test.rename",
  "test.siren",
  "test.signed_out",
  "test.limited",
  "test.brand_down",
  "test.offline",
  "test.cam_offline",
  "test.stream_down",
];

let dir: string;
let cli: string;
let userDataDir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cam-ui-cli-test-"));
  userDataDir = join(dir, "user-data");
  await build({
    configFile: false,
    root: ROOT,
    logLevel: "silent",
    plugins: [
      {
        name: "cli-test-entry",
        enforce: "pre",
        resolveId: (id) => (id === ENTRY ? `\0${ENTRY}` : null),
        load: (id) => (id === `\0${ENTRY}` ? ENTRY_SOURCE : null),
      },
    ],
    ssr: { noExternal: true },
    build: {
      ssr: true,
      outDir: join(dir, "out"),
      emptyOutDir: true,
      minify: false,
      rollupOptions: { input: ENTRY, output: { format: "esm", entryFileNames: "cli.mjs" } },
    },
  });
  cli = join(dir, "out/cli.mjs");
}, 60_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Run = { code: number; stdout: string; stderr: string };

/** Spawns the built CLI with the temp user data dir, and --demo unless demo is false. */
function cam(args: string[], opts: { stdin?: string; env?: Record<string, string>; demo?: boolean } = {}): Promise<Run> {
  return new Promise((done, fail) => {
    const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: undefined, CAM_UI_DEMO: undefined, CAM_UI_USER_DATA_DIR: undefined, ...opts.env };
    const demo = opts.demo === false ? [] : ["--demo"];
    // Without input the child gets no stdin pipe (it reads EOF at once), so nothing is written to a process that may already have exited.
    const argv = [cli, ...demo, "--user-data-dir", userDataDir, ...args];
    const child =
      opts.stdin === undefined
        ? spawn(process.execPath, argv, { env, cwd: dir, stdio: ["ignore", "pipe", "pipe"] })
        : spawn(process.execPath, argv, { env, cwd: dir });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", fail);
    child.on("close", (code) => done({ code: code ?? -1, stdout, stderr }));
    if (child.stdin) {
      child.stdin.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EPIPE") fail(err);
      });
      child.stdin.end(opts.stdin);
    }
  });
}

const parse = (text: string) => JSON.parse(text) as Record<string, unknown>;
const jsonLines = (text: string) => text.trim().split("\n").map(parse);

describe("basics", () => {
  it("prints the version", async () => {
    const r = await cam(["--version"]);
    expect(r).toMatchObject({ code: 0, stdout: `${version}\n` });
  });

  it("prints help with exit 0, and usage with exit 2 when no command is given", async () => {
    const help = await cam(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("run <file.jsonl>");
    expect((await cam(["help"])).stdout).toContain("Global options");
    const none = await cam([]);
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("cam-ui <command>");
  });

  it("exits 2 for an unknown subcommand, unknown flag or bad --format", async () => {
    expect((await cam(["frobnicate"])).code).toBe(2);
    const flag = await cam(["run", "test.list", "--bogus"]);
    expect(flag.code).toBe(2);
    expect(flag.stderr).toContain("--bogus");
    expect((await cam(["run", "test.list", "--format", "yaml"])).code).toBe(2);
  });

  it("help <id> shows the schema, the capability and an example", async () => {
    const r = await cam(["help", "test.siren", "--format", "table"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Sounds the siren");
    expect(r.stdout).toContain("Needs: siren");
    expect(r.stdout).toContain(`cam-ui run test.siren --params '{"camera":"<camera>"}' --confirm`);
    expect((await cam(["help", "nope.nope"])).code).toBe(2);
  });

  it("refuses the live backend under the Node host: nothing calls Wyze", async () => {
    const r = await cam(["run", "test.list"], { demo: false });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("demo mode only");
  });

  it("CAM_UI_DEMO=1 works like --demo", async () => {
    const r = await cam(["run", "test.list"], { demo: false, env: { CAM_UI_DEMO: "1" } });
    expect(r.code).toBe(0);
    expect(parse(r.stdout).ok).toBe(true);
  });

  it("login refuses piped input and --params, so a password is never piped or passed", async () => {
    const piped = await cam(["login", "--format", "table"], { stdin: "demo@example.com\nhunter2\n" });
    expect(piped.code).toBe(2);
    expect(piped.stderr).toContain("login asks for your password, so it needs a terminal");
    const params = await cam(["login", "--params", '{"password":"hunter2"}', "--format", "table"]);
    expect(params.code).toBe(2);
    expect(params.stderr).toContain("never takes --params");
    expect(params.stderr).not.toContain("hunter2");
  });

  it("logout without a terminal asks for --confirm", async () => {
    const r = await cam(["logout"]);
    expect(r.code).toBe(3);
    expect(parse(r.stdout)).toMatchObject({ ok: false, error: { code: "needs_confirm" } });
  });

  it("status runs auth.status (unknown until the auth commands land)", async () => {
    const r = await cam(["status"]);
    expect(r.code).toBe(2);
    expect(parse(r.stdout)).toMatchObject({ ok: false, error: { code: "unknown_command", message: 'Unknown command "auth.status".' } });
  });
});

describe("commands", () => {
  it("prints the registry as JSON when piped", async () => {
    const r = await cam(["commands"]);
    expect(r.code).toBe(0);
    const list = JSON.parse(r.stdout) as { id: string; effect: string; needs: string | null; params: { properties?: Record<string, unknown> } }[];
    expect(list.map((c) => c.id)).toEqual(IDS);
    const siren = list.find((c) => c.id === "test.siren");
    expect(siren).toMatchObject({ effect: "disruptive", needs: "siren" });
    expect(siren?.params.properties).toHaveProperty("confirm");
  });

  it("prints a table with --format table, and nothing with --quiet", async () => {
    const r = await cam(["commands", "--format", "table"]);
    expect(r.stdout.split("\n")[0]).toMatch(/^ID\s+EFFECT\s+LABEL$/);
    expect(r.stdout).toMatch(/test\.siren\s+disruptive\s+Sound test siren/);
    expect(await cam(["commands", "--quiet"])).toMatchObject({ code: 0, stdout: "" });
  });
});

describe("run output", () => {
  it("json is exactly the execute envelope", async () => {
    const r = await cam(["run", "test.rename", "--params", '{"name":"Porch"}']);
    expect(r.code).toBe(0);
    expect(parse(r.stdout)).toEqual({ ok: true, result: { renamed: "Porch" } });
    expect(r.stderr).toBe("");
  });

  it("table renders arrays as columns with shared formatters and - for missing", async () => {
    const r = await cam(["run", "test.list", "--format", "table"]);
    expect(r.code).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^ID\s+NAME\s+ONLINE\s+KBPS\s+FPS$/);
    expect(lines[1]).toMatch(/Test Porch\s+true\s+1\.4 Mbps\s+20 fps/);
    expect(lines[2]).toMatch(/Test Shed\s+false\s+-\s+-$/);
  });

  it("table renders an object's nested rows as a grid, with its other fields as key value blocks", async () => {
    const r = await cam(["run", "test.nested", "--format", "table"]);
    expect(r.code).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^note\s+Two rows$/);
    expect(lines).toContain("ROWS (2)");
    expect(lines).toContain("SUMMARY");
    expect(r.stdout).toMatch(/^total\s+2$/m);
    expect(r.stdout).toMatch(/^ids\s+5 items$/m);
  });

  it("table masks secret fields unless --reveal; json never masks", async () => {
    const masked = await cam(["run", "test.secret", "--format", "table"]);
    expect(masked.stdout).toMatch(/account\s+Test Account/);
    expect(masked.stdout).toMatch(/apiKey\s+\*{8}/);
    expect(masked.stdout).not.toContain("hunter22");
    expect((await cam(["run", "test.secret", "--format", "table", "--reveal"])).stdout).toContain("hunter22");
  });

  it("--quiet prints nothing on success and the error on stderr", async () => {
    const ok = await cam(["run", "test.list", "--quiet"]);
    expect(ok).toMatchObject({ code: 0, stdout: "" });
    const bad = await cam(["run", "test.siren", "--params", '{"camera":"Test Porch"}', "--quiet"]);
    expect(bad.code).toBe(3);
    expect(bad.stdout).toBe("");
    expect(bad.stderr).toMatch(/^error needs_confirm: /);
  });

  it("table errors go to stderr as one line, without color under --no-color", async () => {
    const r = await cam(["run", "test.brand_down", "--format", "table", "--no-color"]);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("error brand_error: Test failure brand_error.\n");
  });

  it("--out is parsed, and refused for a command that returns no image", async () => {
    const r = await cam(["run", "test.list", "--out", join(dir, "x.jpg")]);
    expect(r.code).toBe(2);
    expect(parse(r.stdout)).toMatchObject({ ok: false, error: { code: "bad_params" } });
    expect((await cam(["run", "test.list", "--out"])).code).toBe(2);
  });
});

describe("params sources", () => {
  it("reads --params @file", async () => {
    const file = join(dir, "params.json");
    await writeFile(file, '{"value":"from file"}');
    const r = await cam(["run", "test.echo", "--params", `@${file}`]);
    expect(parse(r.stdout)).toEqual({ ok: true, result: { value: "from file" } });
  });

  it("reads --params - from stdin", async () => {
    const r = await cam(["run", "test.echo", "--params", "-"], { stdin: '{"value":"from stdin"}' });
    expect(parse(r.stdout)).toEqual({ ok: true, result: { value: "from stdin" } });
  });

  it("exits 2 for bad JSON, a non-object or an unreadable file", async () => {
    for (const params of ["{nope", "[1]", `@${join(dir, "missing.json")}`]) {
      const r = await cam(["run", "test.echo", "--params", params]);
      expect(r.code).toBe(2);
      expect(parse(r.stdout)).toMatchObject({ ok: false, error: { code: "bad_params" } });
    }
  });
});

describe("exit codes", () => {
  const cases: [string, string[], number, string][] = [
    ["success", ["run", "test.list"], 0, ""],
    ["unknown_command", ["run", "nope.nope"], 2, "unknown_command"],
    ["bad_params", ["run", "test.rename", "--params", '{"name":""}'], 2, "bad_params"],
    ["needs_confirm", ["run", "test.siren", "--params", '{"camera":"Test Porch"}'], 3, "needs_confirm"],
    ["not_signed_in", ["run", "test.signed_out"], 4, "not_signed_in"],
    ["rate_limited", ["run", "test.limited"], 5, "rate_limited"],
    ["not_supported", ["run", "test.siren", "--params", '{"camera":"Test Shed"}', "--confirm"], 7, "not_supported"],
    ["camera_offline", ["run", "test.cam_offline"], 8, "camera_offline"],
    ["stream_error", ["run", "test.stream_down"], 8, "stream_error"],
    ["brand_error", ["run", "test.brand_down"], 1, "brand_error"],
    ["network_error", ["run", "test.offline"], 1, "network_error"],
  ];
  for (const [name, args, code, errorCode] of cases) {
    it(`${name} exits ${code}`, async () => {
      const r = await cam(args);
      expect(r.code).toBe(code);
      const out = parse(r.stdout);
      if (errorCode) expect(out).toMatchObject({ ok: false, error: { code: errorCode } });
      else expect(out.ok).toBe(true);
    });
  }

  it("not_supported comes before needs_confirm", async () => {
    const r = await cam(["run", "test.siren", "--params", '{"camera":"Test Shed"}']);
    expect(r.code).toBe(7);
  });

  it("--confirm lets a disruptive command run", async () => {
    const r = await cam(["run", "test.siren", "--params", '{"camera":"Test Porch"}', "--confirm"]);
    expect(r.code).toBe(0);
    expect(parse(r.stdout)).toEqual({ ok: true, result: { siren: "Test Porch" } });
  });

  it("rate_limited carries retryAfterSec", async () => {
    const r = await cam(["run", "test.limited"]);
    expect(parse(r.stdout)).toMatchObject({ error: { detail: { retryAfterSec: 30 } } });
  });
});

describe("scripts", () => {
  async function script(name: string, lines: string[]): Promise<string> {
    const file = join(dir, name);
    await writeFile(file, `${lines.join("\n")}\n`);
    return file;
  }

  it("runs every line, skips blanks and comments, and prints one JSON line each", async () => {
    const file = await script("ok.jsonl", [
      "# a comment",
      '{"id": "test.echo", "params": {"value": "one"}}',
      "",
      '{"id": "test.siren", "params": {"camera": "Test Porch", "confirm": true}}',
    ]);
    const r = await cam(["run", file]);
    expect(r.code).toBe(0);
    expect(jsonLines(r.stdout)).toEqual([
      { line: 2, id: "test.echo", ok: true, result: { value: "one" } },
      { line: 4, id: "test.siren", ok: true, result: { siren: "Test Porch" } },
    ]);
  });

  it("prints a table per line with --format table", async () => {
    const file = await script("table.jsonl", ['{"id": "test.echo", "params": {"value": "one"}}']);
    const r = await cam(["run", file, "--format", "table"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^# line 1: test\.echo\nvalue\s+one\n$/);
  });

  it("stops at the first failed line and exits 10", async () => {
    const file = await script("stop.jsonl", [
      '{"id": "test.echo", "params": {"value": "one"}}',
      '{"id": "test.siren", "params": {"camera": "Test Porch"}}',
      '{"id": "test.echo", "params": {"value": "three"}}',
    ]);
    const r = await cam(["run", file]);
    expect(r.code).toBe(10);
    const out = jsonLines(r.stdout);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ line: 2, id: "test.siren", ok: false, error: { code: "needs_confirm" } });
  });

  it("--keep-going runs every line and still exits 10", async () => {
    const file = await script("keep.jsonl", [
      "not json",
      '{"id": "test.siren", "params": {"camera": "Test Shed", "confirm": true}}',
      '{"id": "test.echo", "params": {"value": "three"}}',
    ]);
    const r = await cam(["run", file, "--keep-going"]);
    expect(r.code).toBe(10);
    const out = jsonLines(r.stdout);
    expect(out.map((l) => l.ok)).toEqual([false, false, true]);
    expect(out[0]).toMatchObject({ line: 1, id: null, error: { code: "bad_params" } });
    expect(out[1]).toMatchObject({ line: 2, error: { code: "not_supported" } });
  });

  it("confirm is per line: a global --confirm is refused", async () => {
    const file = await script("confirm.jsonl", ['{"id": "test.siren", "params": {"camera": "Test Porch"}}']);
    const r = await cam(["run", file, "--confirm"]);
    expect(r.code).toBe(2);
    expect(parse(r.stdout)).toMatchObject({ ok: false, error: { code: "bad_params" } });
    expect(JSON.stringify(parse(r.stdout))).toContain('"confirm\\": true');
  });

  it("refuses --params and --out for scripts", async () => {
    const file = await script("flags.jsonl", ['{"id": "test.echo"}']);
    expect((await cam(["run", file, "--params", "{}"])).code).toBe(2);
    expect((await cam(["run", file, "--out", "x.jpg"])).code).toBe(2);
  });

  it("reads a script from stdin with -", async () => {
    const r = await cam(["run", "-"], { stdin: '{"id": "test.echo", "params": {"value": "piped"}}\n' });
    expect(r.code).toBe(0);
    expect(jsonLines(r.stdout)).toEqual([{ line: 1, id: "test.echo", ok: true, result: { value: "piped" } }]);
  });

  it("an unreadable script exits 2", async () => {
    expect((await cam(["run", join(dir, "missing.jsonl")])).code).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// login and logout in process, with a scripted terminal and the real auth
// commands on the demo backend.

describe("login and logout on a scripted terminal", () => {
  type Asked = { question: string; hidden: boolean };

  function terminal(backend: DemoBackend, answers: (string | null)[], opts: { inputIsTTY?: boolean; env?: Record<string, string | undefined> } = {}) {
    const asked: Asked[] = [];
    const next = () => (answers.length ? (answers.shift() as string | null) : null);
    const host: CliHost = {
      ...nodeHost({ demoBackend: () => backend }),
      isTTY: true,
      inputIsTTY: opts.inputIsTTY ?? true,
      // Only what a test sets: the runner's own environment never reaches a sign-in.
      env: opts.env ?? {},
      prompt: async (question) => (asked.push({ question, hidden: false }), next()),
      promptSecret: async (question) => (asked.push({ question, hidden: true }), next()),
    };
    return { host, asked };
  }

  async function cli(host: CliHost, args: string[]) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(["--demo", "--no-color", ...args], { stdout: (t) => void (stdout += t), stderr: (t) => void (stderr += t) }, host);
    return { code, stdout, stderr };
  }

  const ANSWERS = ["demo@example.com", "Pa55word!secret", "key-id-1234abcd", "api-key-0123456789"];

  it("login asks for each field, hiding the password and API Key, and signs in", async () => {
    const backend = createDemoBackend({ scenario: "signed_out" });
    const { host, asked } = terminal(backend, [...ANSWERS]);
    const r = await cli(host, ["login"]);
    expect(r).toMatchObject({ code: 0, stdout: "Signed in to Demo as demo@example.com.\n" });
    expect(asked).toEqual([
      { question: "Email: ", hidden: false },
      { question: "Password: ", hidden: true },
      { question: "Key ID: ", hidden: false },
      { question: "API Key: ", hidden: true },
    ]);
    expect((await backend.status()).signedIn).toBe(true);
    expect(r.stdout + r.stderr).not.toMatch(/Pa55word|api-key-0123/);
  });

  it("login asks for the code when the email wants one, and asks again after a wrong one", async () => {
    const backend = createDemoBackend({ scenario: "signed_out" });
    const { host, asked } = terminal(backend, ["demo+code@example.com", ...ANSWERS.slice(1), "000000", DEMO_CODE]);
    const r = await cli(host, ["login", "demo"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("Enter the code from your authenticator app.");
    expect(r.stderr).toContain("brand_error: That code is not right.");
    expect(asked.slice(4)).toEqual([
      { question: "Code: ", hidden: false },
      { question: "Code: ", hidden: false },
    ]);
    expect((await backend.status()).signedIn).toBe(true);
  });

  it("login gives up after three wrong codes, and prints JSON when asked", async () => {
    const backend = createDemoBackend({ scenario: "signed_out" });
    const { host } = terminal(backend, ["demo+code@example.com", ...ANSWERS.slice(1), "1", "2", "3", DEMO_CODE]);
    const r = await cli(host, ["login", "--format", "json"]);
    expect(r.code).toBe(1);
    expect(parse(r.stdout)).toMatchObject({ ok: false, error: { code: "brand_error" } });
    expect((await backend.status()).signedIn).toBe(false);
  });

  it("login stops when input ends, and refuses an unknown brand", async () => {
    const backend = createDemoBackend({ scenario: "signed_out" });
    expect((await cli(terminal(backend, ["demo@example.com", null]).host, ["login"])).code).toBe(130);
    const unknown = await cli(terminal(backend, []).host, ["login", "acme"]);
    expect(unknown.code).toBe(7);
    expect(unknown.stderr).toContain("No acme account to sign in to.");
    expect((await cli(terminal(backend, []).host, ["login", "demo", "extra"])).code).toBe(2);
  });

  // Invented values only. The demo brand reads DEMO_*; Wyze's fields map to WYZE_*.
  const [email, password, keyId, apiKey] = ANSWERS as [string, string, string, string];
  const ENV = { DEMO_EMAIL: email, DEMO_PASSWORD: password, DEMO_KEY_ID: keyId, DEMO_API_KEY: apiKey };

  it("names each sign-in field's variable from the brand and field (WYZE_EMAIL, WYZE_KEY_ID)", () => {
    expect(WYZE_SETUP.fields.map((f) => loginEnvName("wyze", f.name))).toEqual(["WYZE_EMAIL", "WYZE_PASSWORD", "WYZE_KEY_ID", "WYZE_API_KEY"]);
  });

  it("login takes every field from the environment, prints none of them, and still asks for the code", async () => {
    const backend = createDemoBackend({ scenario: "signed_out" });
    const env = { ...ENV, DEMO_EMAIL: "demo+code@example.com" };
    const { host, asked } = terminal(backend, ["000000", DEMO_CODE], { env });
    const r = await cli(host, ["login"]);
    expect(r.code).toBe(0);
    expect(asked).toEqual([
      { question: "Code: ", hidden: false },
      { question: "Code: ", hidden: false },
    ]);
    for (const name of Object.keys(ENV)) expect(r.stderr).toContain(`Using ${name} from the environment.`);
    expect(r.stdout + r.stderr).not.toMatch(/Pa55word|api-key-0123|key-id-1234/);
    expect((await backend.status()).signedIn).toBe(true);
  });

  it("login asks only for the fields the environment lacks (empty counts as unset)", async () => {
    const backend = createDemoBackend({ scenario: "signed_out" });
    const { host, asked } = terminal(backend, [password, apiKey], { env: { DEMO_EMAIL: email, DEMO_KEY_ID: keyId, DEMO_PASSWORD: "" } });
    const r = await cli(host, ["login"]);
    expect(r.code).toBe(0);
    expect(asked).toEqual([
      { question: "Password: ", hidden: true },
      { question: "API Key: ", hidden: true },
    ]);
    expect(r.stdout + r.stderr).not.toMatch(/Pa55word|api-key-0123|key-id-1234/);
  });

  it("login ignores the environment under the fake Wyze and still needs a terminal", async () => {
    const backend = createDemoBackend({ scenario: "signed_out" });
    const { host, asked } = terminal(backend, [...ANSWERS], { env: { ...ENV, CAM_UI_FAKE_ORIGIN: "http://127.0.0.1:4000" } });
    expect((await cli(host, ["login"])).code).toBe(0);
    expect(asked.map((a) => a.question)).toEqual(["Email: ", "Password: ", "Key ID: ", "API Key: "]);
    const piped = terminal(createDemoBackend({ scenario: "signed_out" }), [], { env: ENV, inputIsTTY: false });
    const r = await cli(piped.host, ["login"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("needs a terminal");
  });

  it("no surface but login reads the sign-in variables: run, scripts and MCP refuse auth.login.start", async () => {
    const backend = createDemoBackend({ scenario: "signed_out" });
    const r = await cli(terminal(backend, [], { env: ENV }).host, ["run", "auth.login.start", "--params", '{"brand":"demo","fields":{}}']);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain("Sign in with cam-ui login");
    expect((await backend.status()).signedIn).toBe(false);
    // Nothing else in the app names them: the window, engine, run, MCP and the fake flows never read them.
    const { execFileSync } = await import("node:child_process");
    const hits = execFileSync("git", ["grep", "-l", "-E", "WYZE_(EMAIL|PASSWORD|KEY_ID|API_KEY)|loginEnvName", "--", "src", "test", "scripts", ":!scripts/wyze-capture.mjs", ":!scripts/wyze-capture.test.ts", ":!test/cli/cli.test.ts"], { cwd: ROOT, encoding: "utf8" }).trim().split("\n");
    expect(hits).toEqual(["src/cli/run.ts"]);
  });

  it("logout asks first and signs out on yes", async () => {
    const backend = createDemoBackend();
    const no = await cli(terminal(backend, ["n"]).host, ["logout"]);
    expect(no).toMatchObject({ code: 3, stderr: "Not signed out.\n" });
    expect((await backend.status()).signedIn).toBe(true);
    const { host, asked } = terminal(backend, ["y"]);
    const yes = await cli(host, ["logout"]);
    expect(yes).toMatchObject({ code: 0, stdout: "Signed out of Demo.\n" });
    expect(asked[0]?.question).toMatch(/^Sign out of Demo\? .* \[y\/N\] $/);
    expect((await backend.status()).signedIn).toBe(false);
  });

  it("run and scripts refuse auth.login.start, so a password never sits in --params or a file", async () => {
    const backend = createDemoBackend({ scenario: "signed_out" });
    const params = JSON.stringify({ brand: "demo", fields: { email: "demo@example.com", password: "Pa55word!secret", keyId: "k", apiKey: "a" } });
    const one = await cli(terminal(backend, []).host, ["run", "auth.login.start", "--params", params]);
    expect(one.code).toBe(2);
    expect(one.stderr).toContain("Sign in with cam-ui login");
    const script = join(dir, "login.jsonl");
    await writeFile(script, `{"id":"auth.login.start","params":${params}}\n`);
    const lines = await cli(terminal(backend, []).host, ["run", script]);
    expect(lines.code).toBe(10);
    expect(lines.stderr).toContain("Sign in with cam-ui login");
    expect((await backend.status()).signedIn).toBe(false);
  });

  it("logout --confirm signs out without asking", async () => {
    const backend = createDemoBackend();
    const { host, asked } = terminal(backend, [], { inputIsTTY: false });
    const r = await cli(host, ["logout", "--confirm", "--format", "json"]);
    expect(r.code).toBe(0);
    expect(parse(r.stdout)).toMatchObject({ ok: true, result: { brand: "demo", signedIn: false } });
    expect(asked).toEqual([]);
  });
});

describe("ttyLineReader", () => {
  function fakeTty() {
    const stdin = Object.assign(new EventEmitter(), { setRawMode: vi.fn(), resume: vi.fn(), pause: vi.fn() });
    let out = "";
    const stderr = { write: (t: string) => ((out += t), true) };
    const restore: (() => void)[] = [];
    const read = ttyLineReader(stdin as unknown as NodeJS.ReadStream, stderr as unknown as NodeJS.WriteStream, (r) => void restore.push(r));
    return { stdin, read, output: () => out, exit: () => restore.forEach((r) => r()) };
  }

  it("hides a secret, handles backspace, and keeps pasted text for the next question", async () => {
    const t = fakeTty();
    const secret = t.read("Password: ", false);
    t.stdin.emit("data", "hunterX\u007f2\r\nnext line\r");
    expect(await secret).toBe("hunter2");
    expect(t.output()).toBe("Password: \n");
    expect(await t.read("Email: ", true)).toBe("next line");
    expect(t.output()).toBe("Password: \nEmail: next line\n");
    // Echo stays off between questions, and comes back only at exit.
    expect(t.stdin.setRawMode.mock.calls).toEqual([[true]]);
    t.exit();
    expect(t.stdin.setRawMode).toHaveBeenLastCalledWith(false);
  });

  it("answers null for Ctrl D on an empty line", async () => {
    const t = fakeTty();
    const answer = t.read("Code: ", true);
    t.stdin.emit("data", "\u0004");
    expect(await answer).toBeNull();
  });
});
