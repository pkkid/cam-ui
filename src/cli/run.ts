/**
 * The built-in subcommands: `run`, `commands`, `help`, `status`, `login` and
 * `logout`, ported from Mesh UI. `login` and `logout` add terminal prompts
 * around their commands and nothing else. Each one only calls `engine.execute` or
 * `engine.commands`; no logic a command owns lives here.
 * See docs/architecture/cli-and-mcp.md.
 */

import { readFile } from "node:fs/promises";
import type { SetupSpec } from "../core/backend";
import type { ExecuteError, ExecuteResult } from "../core/errors";
import type { LoginOutcome } from "../core/model";
import type { CommandInfo } from "../core/registry";
import { USAGE } from "./args";
import { errorLine, json, maskSensitive, prettyJson, renderGrid, renderTable } from "./format";
import { type CliContext, type CliIo, EXIT, exitFor } from "./index";
import { runScript } from "./script";

/** A usage problem found before anything ran (bad params JSON, missing file). */
export class UsageError extends Error {}

type Params = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Params => v !== null && typeof v === "object" && !Array.isArray(v);

/** `--params` as inline JSON, `@file` or `-` (stdin). Always an object. */
export async function readParams(source: string | null, ctx: CliContext): Promise<Params> {
  if (source === null) return {};
  let text: string;
  if (source === "-") text = await ctx.host.readStdin();
  else if (source.startsWith("@")) {
    try {
      text = await readFile(source.slice(1), "utf8");
    } catch {
      throw new UsageError(`Cannot read params file ${source.slice(1)}.`);
    }
  } else text = source;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new UsageError("--params is not valid JSON.");
  }
  if (!isPlainObject(value)) throw new UsageError("--params must be a JSON object.");
  return value;
}

/** Prints a usage problem in the chosen format and returns exit 2. */
export function usage(io: CliIo, ctx: CliContext, message: string): number {
  const error: ExecuteError = { code: "bad_params", message };
  if (ctx.format === "json" && !ctx.args.flags.quiet) io.stdout(json({ ok: false, error }));
  else io.stderr(errorLine(error, ctx.style));
  return EXIT.usage;
}

/** Prints one execute result and returns its exit code. */
export function report(result: ExecuteResult, io: CliIo, ctx: CliContext, secret = false): number {
  const { quiet, reveal } = ctx.args.flags;
  if (!result.ok) {
    if (ctx.format === "json" && !quiet) io.stdout(json(result));
    else io.stderr(errorLine(result.error, ctx.style));
    return exitFor(result.error.code);
  }
  if (quiet) return EXIT.ok;
  if (ctx.format === "json") io.stdout(json(result));
  else io.stdout(renderTable(secret && !reveal ? maskSensitive(result.result) : result.result, ctx.style, Date.now()));
  return EXIT.ok;
}

async function info(ctx: CliContext, id: string): Promise<CommandInfo | undefined> {
  return (await ctx.engine()).commands().find((c) => c.id === id);
}

/** Commands that take a password or key: on the CLI only `login` runs them, so a secret is never in --params, a file or a script. */
export const LOGIN_ONLY = new Set(["auth.login.start"]);
export const LOGIN_ONLY_MESSAGE = "Sign in with cam-ui login; it asks on the terminal, so the password is never in a file or the shell history.";

/** Runs one command id with the CLI's params and confirm flags. */
async function runOne(io: CliIo, ctx: CliContext, id: string): Promise<number> {
  if (LOGIN_ONLY.has(id)) return usage(io, ctx, LOGIN_ONLY_MESSAGE);
  let params: Params;
  try {
    params = await readParams(ctx.args.flags.params, ctx);
  } catch (err) {
    if (err instanceof UsageError) return usage(io, ctx, err.message);
    throw err;
  }
  const command = await info(ctx, id);
  // --out names the file for an image result (camera.snapshot, event.clip.save): the command's `out` param.
  if (ctx.args.flags.out !== null) {
    if (command && command.sensitive !== "image") return usage(io, ctx, `--out applies only to commands that return an image; ${id} does not.`);
    params = { ...params, out: ctx.args.flags.out };
  }
  if (ctx.args.flags.confirm) params = { ...params, confirm: true };
  const result = await (await ctx.engine()).execute(id, params);
  return report(result, io, ctx, command?.sensitive === "secret");
}

/** Script targets: a file ending .jsonl, a path, or - for stdin. */
const isScript = (target: string) => target === "-" || target.endsWith(".jsonl") || /[\\/]/.test(target);

export async function runRun(_argv: string[], io: CliIo, ctx: CliContext): Promise<number> {
  const [, target, extra] = ctx.args.positionals;
  if (!target) return usage(io, ctx, "run needs a command id or a script file.");
  if (extra) return usage(io, ctx, `Unexpected argument "${extra}".`);
  if (isScript(target)) return runScript(io, ctx, target);
  return runOne(io, ctx, target);
}

export async function runCommands(_argv: string[], io: CliIo, ctx: CliContext): Promise<number> {
  if (ctx.args.positionals.length > 1) return usage(io, ctx, "commands takes no arguments.");
  const list = (await ctx.engine()).commands();
  if (ctx.args.flags.quiet) return EXIT.ok;
  if (ctx.format === "json") io.stdout(json(list));
  else if (list.length === 0) io.stdout("No commands.\n");
  else io.stdout(renderGrid(["ID", "EFFECT", "LABEL"], list.map((c) => [c.id, c.effect, c.label]), ctx.style));
  return EXIT.ok;
}

/** An example params object from a JSON Schema: required keys with placeholder values. */
function example(schema: Record<string, unknown>): Params {
  const props = (schema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[] }>;
  const required = new Set((schema.required ?? []) as string[]);
  const out: Params = {};
  for (const [key, prop] of Object.entries(props)) {
    if (!required.has(key)) continue;
    if (prop.enum?.length) out[key] = prop.enum[0];
    else if (prop.type === "boolean") out[key] = true;
    else if (prop.type === "number" || prop.type === "integer") out[key] = 1;
    else out[key] = `<${key}>`;
  }
  return out;
}

const TOPICS = new Set(["commands", "run", "login", "logout", "status", "mcp", "help"]);

export async function runHelp(_argv: string[], io: CliIo, ctx: CliContext): Promise<number> {
  const topic = ctx.args.positionals[1];
  if (!topic || TOPICS.has(topic)) {
    io.stdout(USAGE);
    return EXIT.ok;
  }
  const command = await info(ctx, topic);
  if (!command) {
    io.stderr(`No command "${topic}". Run cam-ui commands for the list.\n`);
    return EXIT.usage;
  }
  if (ctx.format === "json") {
    io.stdout(json(command));
    return EXIT.ok;
  }
  const params = example(command.params);
  const quoted = Object.keys(params).length ? ` --params '${JSON.stringify(params)}'` : "";
  const confirm = command.effect === "disruptive" || command.effect === "destructive" ? " --confirm" : "";
  const lines = [`${command.id}  ${command.label}`];
  if (command.description) lines.push(command.description);
  lines.push(`Effect: ${command.effect}${command.confirmsWhen ? " (needs --confirm when it would stop a camera watching or alerting)" : ""}`);
  if (command.needs) lines.push(`Needs: ${command.needs} (cameras without it answer not_supported)`);
  lines.push("", "Params (JSON Schema):", prettyJson(command.params).trimEnd(), "");
  lines.push("Example:", `  cam-ui run ${command.id}${quoted}${confirm}`, "");
  io.stdout(lines.join("\n"));
  return EXIT.ok;
}

/** `status`: auth.status, one entry per brand. */
export async function runStatus(_argv: string[], io: CliIo, ctx: CliContext): Promise<number> {
  return report(await (await ctx.engine()).execute("auth.status", {}), io, ctx);
}

// ---------------------------------------------------------------------------
// login and logout: prompts on the terminal, then auth.login.start,
// auth.login.verify and auth.logout. Secrets are typed with echo off and are
// never taken from flags, --params or piped input.

/** How many codes `login` asks for before it gives up. */
export const CODE_TRIES = 3;

type Signable = { brand: string; label: string; setup: SetupSpec };

/** The brand named on the line, or the only one with an account. A message when that is unclear. */
async function pickBrand(ctx: CliContext, verb: string): Promise<Signable | string> {
  const named = ctx.args.positionals[1];
  const brands = (await ctx.engine()).backends.filter((b) => b.setup.kind === "account");
  if (named) return brands.find((b) => b.brand === named) ?? `No ${named} account to ${verb}. Brands: ${brands.map((b) => b.brand).join(", ") || "none"}.`;
  if (brands.length === 1) return brands[0] as Signable;
  if (brands.length === 0) return "No camera brand to sign in to.";
  return `Name the brand: cam-ui ${verb === "sign in to" ? "login" : "logout"} <brand> (${brands.map((b) => b.brand).join(", ")}).`;
}

/** Checks shared by login and logout: no --params, at most a brand on the line. */
function lineProblem(ctx: CliContext, name: string): string | null {
  if (ctx.args.flags.params !== null) return `${name} asks on the terminal and never takes --params.`;
  const extra = ctx.args.positionals[2];
  return extra ? `Unexpected argument "${extra}".` : null;
}

const cancelled = (io: CliIo, what: string) => {
  io.stderr(`${what} cancelled.\n`);
  return EXIT.interrupted;
};

/** Prints a finished sign-in or sign-out in the chosen format. */
function done(result: ExecuteResult, io: CliIo, ctx: CliContext, line: string): number {
  if (!result.ok || ctx.format === "json") return report(result, io, ctx);
  if (!ctx.args.flags.quiet) io.stdout(`${line}\n`);
  return EXIT.ok;
}

/**
 * The environment variable `login` reads a sign-in field from before asking:
 * the brand and field name in upper snake case (`WYZE_EMAIL`, `WYZE_KEY_ID`).
 */
export function loginEnvName(brand: string, field: string): string {
  return `${brand}_${field.replace(/([a-z0-9])([A-Z])/g, "$1_$2")}`.toUpperCase();
}

/**
 * The sign-in values the environment gives (docs/architecture/cli-and-mcp.md):
 * only for a person's real sign-in, so none under the fake Wyze
 * (`CAM_UI_FAKE_ORIGIN`), where a real account must never go. Empty counts as unset.
 */
function loginEnv(ctx: CliContext, brand: string, name: string): string | null {
  const { env } = ctx.host;
  if (env.CAM_UI_FAKE_ORIGIN) return null;
  const value = env[loginEnvName(brand, name)];
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * `login [brand]`: takes each of the brand's fields from the environment
 * (`loginEnv`) or asks on the terminal (secrets hidden), then asks for a code
 * if the brand wants one. Values are never printed; progress names the variable only.
 */
export async function runLogin(_argv: string[], io: CliIo, ctx: CliContext): Promise<number> {
  const problem = lineProblem(ctx, "login");
  if (problem) return usage(io, ctx, problem);
  if (!ctx.host.inputIsTTY) return usage(io, ctx, "login asks for your password, so it needs a terminal. Run it in one (input cannot be piped).");
  const picked = await pickBrand(ctx, "sign in to");
  if (typeof picked === "string") return report({ ok: false, error: { code: "not_supported", message: picked } }, io, ctx);
  const { brand, label, setup } = picked;
  const engine = await ctx.engine();

  io.stderr(`Sign in to ${label}.\n`);
  const fields: Record<string, string> = {};
  for (const f of setup.fields) {
    const given = loginEnv(ctx, brand, f.name);
    if (given !== null) {
      io.stderr(`Using ${loginEnvName(brand, f.name)} from the environment.\n`);
      fields[f.name] = given;
      continue;
    }
    if (f.hint) io.stderr(`${f.hint}\n`);
    const answer = f.secret ? await ctx.host.promptSecret(`${f.label}: `) : await ctx.host.prompt(`${f.label}: `);
    if (answer === null) return cancelled(io, "Sign-in");
    fields[f.name] = answer;
  }
  let result = await engine.execute<LoginOutcome>("auth.login.start", { brand, fields });
  for (let tries = 0; result.ok && result.result.state === "needs_verification"; ) {
    if (tries === 0) io.stderr(`${result.result.hint ?? `${label} sent a sign-in code.`}\n`);
    const code = await ctx.host.prompt("Code: ");
    if (code === null) return cancelled(io, "Sign-in");
    const verified = await engine.execute<LoginOutcome>("auth.login.verify", { brand, code });
    tries++;
    // A wrong code (the brand refused it) asks again, a few times.
    if (!verified.ok && verified.error.code === "brand_error" && tries < CODE_TRIES) {
      io.stderr(errorLine(verified.error, ctx.style));
      continue;
    }
    result = verified;
    break;
  }
  const account = result.ok && result.result.state === "signed_in" ? result.result.account : null;
  return done(result, io, ctx, `Signed in to ${label}${account ? ` as ${account}` : ""}.`);
}

/** `logout [brand]`: asks first (or takes --confirm), then auth.logout. */
export async function runLogout(_argv: string[], io: CliIo, ctx: CliContext): Promise<number> {
  const problem = lineProblem(ctx, "logout");
  if (problem) return usage(io, ctx, problem);
  const picked = await pickBrand(ctx, "sign out of");
  if (typeof picked === "string") return report({ ok: false, error: { code: "not_supported", message: picked } }, io, ctx);
  const { brand, label } = picked;
  if (!ctx.args.flags.confirm) {
    const question = `Sign out of ${label}? Its tokens and camera keys are forgotten on this computer. [y/N] `;
    if (!ctx.host.inputIsTTY) {
      const error = { code: "needs_confirm" as const, message: `Signing out forgets ${label}'s tokens and camera keys on this computer. Pass --confirm to sign out without asking.` };
      return report({ ok: false, error }, io, ctx);
    }
    const answer = await ctx.host.prompt(question);
    if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
      io.stderr("Not signed out.\n");
      return EXIT.needsConfirm;
    }
  }
  const result = await (await ctx.engine()).execute("auth.logout", { brand });
  return done(result, io, ctx, `Signed out of ${label}.`);
}
