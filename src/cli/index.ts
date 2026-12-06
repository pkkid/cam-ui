/**
 * The `cam-ui` CLI entry, ported from Mesh UI. The Electron host calls
 * `runCli(argv, io, host)` for `--cli` (no window) and exits with the code it
 * returns; `cliMain` does that for a whole process.
 * See docs/architecture/cli-and-mcp.md.
 *
 * The host builds the engine: the Electron host owns the SecretStore and
 * config paths (the live backends, M1.3 and M3) and the stream server
 * (src/main/streamd.ts), while `nodeHost()` serves tests with the demo
 * backend only. `nodeHost` is not a shipped surface: every `cam-ui` launcher
 * (packaged, and scripts/cam-ui-dev.mjs) runs the Electron `--cli` host.
 *
 * Registration file: one-line edits by anyone.
 */

import { join } from "node:path";
import { createInterface } from "node:readline";
import { version as packageVersion } from "../../package.json";
import type { Grant } from "../core/access";
import type { Backend } from "../core/backend";
import { createDemoBackend, createDemoStreams, type DemoBackend, isDemoBackend } from "../core/demo";
import { createEngine, type Engine, memorySettings } from "../core/engine";
import type { ErrorCode } from "../core/errors";
import type { AppSettings } from "../core/model";
import { fileSettings } from "../core/settings";
import type { AnyCommand, Surface } from "../core/spec";
import type { StreamServer } from "../core/streams";
import { type CliFlags, type Format, type ParsedArgs, parseArgs, USAGE } from "./args";
import type { Style } from "./format";
import { runCommands, runHelp, runLogin, runLogout, runRun, runStatus } from "./run";

export type CliIo = {
  stdout(text: string): void;
  stderr(text: string): void;
};

export type BackendMode = "live" | "demo";

export type EngineRequest = {
  mode: BackendMode;
  surface: Surface;
  /** From --user-data-dir or CAM_UI_USER_DATA_DIR; null: the host default. */
  userDataDir: string | null;
};

/**
 * An engine with the access grant it enforces. A live CLI or MCP engine
 * carries `accessControl(settings, surface).grant`, so MCP lists tools by the
 * level and switches set in the window; no `grant` (demo) is never limited.
 */
export type HostEngine = { engine: Engine; grant?: () => Promise<Grant> };

export const isHostEngine = (v: Engine | HostEngine): v is HostEngine =>
  "engine" in v && typeof (v as HostEngine).engine?.execute === "function";

/** What differs per runtime. Tokens and keys never leave the engine the host builds. */
export interface CliHost {
  version: string;
  /** stdout is a terminal (table output by default). */
  isTTY: boolean;
  env: Record<string, string | undefined>;
  /** A bare engine, or one with its grant (a live CLI or MCP run). */
  createEngine(req: EngineRequest): Engine | HostEngine | Promise<Engine | HostEngine>;
  readStdin(): Promise<string>;
  /** stdin is a terminal: `login` asks only there, so a password is never piped in. */
  inputIsTTY: boolean;
  /** Asks one question on the terminal; null when input has ended. */
  prompt(question: string): Promise<string | null>;
  /** Asks for a secret with echo off (a password, an API key); null when input has ended or Ctrl C was pressed. */
  promptSecret(question: string): Promise<string | null>;
  /** Stops what the engines started (the stream server); cliMain awaits it before exit. */
  close?(): Promise<void>;
}

/** What every subcommand gets besides argv. */
export type CliContext = {
  args: ParsedArgs;
  host: CliHost;
  format: Format;
  style: Style;
  /** The engine for this run, built once. */
  engine(surface?: Surface): Promise<Engine>;
  /** The same engine with its grant, for `mcp`'s tool list. */
  hostEngine(surface?: Surface): Promise<HostEngine>;
};

/** A subcommand gets the full argv (global flags included) and returns an exit code. */
export type Subcommand = (argv: string[], io: CliIo, ctx: CliContext) => Promise<number>;

/** Exit codes from docs/architecture/cli-and-mcp.md#exit-codes: Mesh UI's, plus 7 and 8. */
export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  needsConfirm: 3,
  notSignedIn: 4,
  rateLimited: 5,
  accessDenied: 6,
  notSupported: 7,
  /** stream_error and camera_offline. */
  stream: 8,
  scriptFailed: 10,
  interrupted: 130,
} as const;

/** The exit code for an engine error code. */
export function exitFor(code: ErrorCode): number {
  switch (code) {
    case "unknown_command":
    case "bad_params":
      return EXIT.usage;
    case "needs_confirm":
      return EXIT.needsConfirm;
    case "not_signed_in":
    case "needs_verification":
      return EXIT.notSignedIn;
    case "rate_limited":
      return EXIT.rateLimited;
    case "access_denied":
      return EXIT.accessDenied;
    case "not_supported":
      return EXIT.notSupported;
    case "stream_error":
    case "camera_offline":
      return EXIT.stream;
    default:
      return EXIT.failed;
  }
}

/** Subcommands, one line each, alphabetical: `mcp: runMcp,` */
const subcommands: Record<string, Subcommand> = {
  commands: runCommands,
  help: runHelp,
  login: runLogin,
  logout: runLogout,
  mcp: (argv, io, ctx) => import("./mcp").then((m) => m.runMcp(argv, io, () => ctx.hostEngine("mcp"))),
  run: runRun,
  status: runStatus,
};

/** Subcommands that take only the flags in args.ts; others (mcp) parse their own. */
const STRICT = new Set(["commands", "help", "login", "logout", "run", "status"]);

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

const isTruthy = (v: string | undefined) => v !== undefined && v !== "" && v !== "0" && v !== "false";

function modeFor(flags: CliFlags, env: CliHost["env"]): BackendMode {
  return flags.demo || isTruthy(env.CAM_UI_DEMO) ? "demo" : "live";
}

export async function runCli(argv: string[], io: CliIo = defaultIo, host: CliHost = nodeHost()): Promise<number> {
  const args = parseArgs(argv);
  const { flags } = args;
  if (args.error) {
    io.stderr(`${args.error} See cam-ui --help.\n`);
    return EXIT.usage;
  }
  const name = args.positionals[0];
  if (flags.version && !name) {
    io.stdout(`${host.version}\n`);
    return EXIT.ok;
  }
  if (!name) {
    if (flags.help) {
      io.stdout(USAGE);
      return EXIT.ok;
    }
    io.stderr(USAGE);
    return EXIT.usage;
  }
  const run = subcommands[name];
  if (!run) {
    io.stderr(`Unknown command "${name}". See cam-ui --help.\n`);
    return EXIT.usage;
  }
  if (STRICT.has(name) && args.unknown.length) {
    io.stderr(`Unknown option ${args.unknown[0]}. See cam-ui --help.\n`);
    return EXIT.usage;
  }
  if (flags.help && STRICT.has(name) && name !== "help") {
    io.stdout(USAGE);
    return EXIT.ok;
  }

  const mode = modeFor(flags, host.env);
  const userDataDir = flags.userDataDir ?? host.env.CAM_UI_USER_DATA_DIR ?? null;
  let built: Promise<HostEngine> | null = null;
  const hostEngine = (surface: Surface = "cli") =>
    (built ??= Promise.resolve()
      .then(() => host.createEngine({ mode, surface, userDataDir }))
      .then((made) => (isHostEngine(made) ? made : { engine: made })));
  const ctx: CliContext = {
    args,
    host,
    format: flags.format ?? (host.isTTY ? "table" : "json"),
    style: { color: host.isTTY && !flags.noColor && !isTruthy(host.env.NO_COLOR) },
    engine: (surface) => hostEngine(surface).then((made) => made.engine),
    hostEngine,
  };
  try {
    return await run(argv, io, ctx);
  } catch (err) {
    // Only a host that cannot build the engine gets here (for example the
    // live backend under the Node host); execute itself never throws.
    io.stderr(`${err instanceof Error ? err.message : String(err)}\n`);
    return EXIT.usage;
  }
}

// ---------------------------------------------------------------------------
// Node host: tests and the dev launcher. No live backend: live sessions
// belong to the Electron host and its keychain-backed SecretStore.

export type NodeHostOptions = {
  /** Command specs for the engine; default every registered command. */
  commands?: AnyCommand[];
  /** Demo backend override for tests; default the fixtures in src/core/demo. */
  demoBackend?: () => Backend;
  /**
   * The stream server host, injected so src/cli never imports src/main:
   * `createStreamdHost` from src/main/streamd.ts fits. Given, demo engines
   * stream through the real `cam-ui-streamd` (started on first need, or its
   * simulated fallback with one log line when the binary is missing) and
   * `close` stops it. Default: M1's simulated demo streams.
   */
  streams?: DemoStreamsHost;
};

/** The part of src/main/streamd.ts's `StreamdHost` the CLI uses. */
export type DemoStreamsHost = {
  demoStreams(backend: DemoBackend, settings?: () => Promise<AppSettings>): StreamServer;
  stopAll(): Promise<void>;
};

export const NO_LIVE_BACKEND = "This CLI runs without the app's OS keychain, so it has demo mode only. Use the cam-ui launcher for a camera account, or --demo (CAM_UI_DEMO=1).";

/**
 * Reads one line from a terminal in raw mode, echoing typed characters only
 * when `echo` is set. Ctrl C sends SIGINT (cliMain exits 130) and answers
 * null; Ctrl D on an empty line answers null. Text typed past the newline
 * (a paste) is kept for the next question. Raw mode (no terminal echo) stays
 * on from the first question until the process exits, so a paste that
 * arrives between two questions is never echoed.
 */
export function ttyLineReader(stdin: NodeJS.ReadStream = process.stdin, out: NodeJS.WriteStream = process.stderr, onExit: (restore: () => void) => void = (r) => process.once("exit", r)) {
  let carry = "";
  let raw = false;
  return (question: string, echo: boolean): Promise<string | null> =>
    new Promise((resolve) => {
      out.write(question);
      let line = "";
      const finish = (value: string | null, rest = "") => {
        carry = rest;
        stdin.off("data", onData);
        stdin.pause();
        out.write("\n");
        resolve(value);
      };
      const onData = (chunk: Buffer | string) => {
        const text = String(chunk);
        for (let i = 0; i < text.length; i++) {
          const ch = text[i] as string;
          if (ch === "\r" || ch === "\n") return finish(line, text.slice(i + 1).replace(/^\n/, ""));
          if (ch === "\u0003") {
            finish(null);
            process.kill(process.pid, "SIGINT");
            return;
          }
          if (ch === "\u0004") {
            if (line === "") return finish(null);
            continue;
          }
          if (ch === "\u007f" || ch === "\b") {
            if (line && echo) out.write("\b \b");
            line = line.slice(0, -1);
            continue;
          }
          if (ch < " ") continue;
          line += ch;
          if (echo) out.write(ch);
        }
      };
      if (!raw) {
        raw = true;
        stdin.setRawMode(true);
        onExit(() => stdin.setRawMode(false));
      }
      stdin.resume();
      stdin.on("data", onData);
      if (carry) {
        const pending = carry;
        carry = "";
        onData(pending);
      }
    });
}

/** The Node host always builds a bare (demo) engine. */
export type NodeHost = Omit<CliHost, "createEngine"> & { createEngine(req: EngineRequest): Engine };

export function nodeHost(opts: NodeHostOptions = {}): NodeHost {
  let lines: AsyncIterator<string> | null = null;
  let tty: ReturnType<typeof ttyLineReader> | null = null;
  const inputIsTTY = process.stdin.isTTY === true;
  const streamsHost = opts.streams;
  return {
    version: packageVersion,
    isTTY: process.stdout.isTTY === true,
    inputIsTTY,
    env: process.env,
    createEngine({ mode, surface, userDataDir }) {
      if (mode !== "demo") throw new Error(NO_LIVE_BACKEND);
      const backend = (opts.demoBackend ?? createDemoBackend)();
      // settings.json in the user data dir when one is given, else in memory.
      const settings = userDataDir ? fileSettings(join(userDataDir, "settings.json")) : memorySettings();
      // One demo world for both, so writes show in stream status.
      const streams = !isDemoBackend(backend)
        ? createDemoStreams()
        : streamsHost
          ? streamsHost.demoStreams(backend, () => settings.get())
          : createDemoStreams(backend);
      return createEngine({
        backends: [backend],
        streams,
        commands: opts.commands,
        settings,
        surface,
        host: { version: packageVersion, configDir: userDataDir, demo: true },
      });
    },
    async readStdin() {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString("utf8");
    },
    async prompt(question) {
      // On a terminal both prompts share one raw reader, so a hidden answer never shows up in the next line.
      if (inputIsTTY) return (tty ??= ttyLineReader())(question, true);
      process.stderr.write(question);
      lines ??= createInterface({ input: process.stdin, terminal: false })[Symbol.asyncIterator]();
      const next = await lines.next();
      return next.done ? null : next.value;
    },
    async promptSecret(question) {
      // Never read a secret from piped input.
      if (!inputIsTTY) return null;
      return (tty ??= ttyLineReader())(question, false);
    },
    ...(streamsHost ? { close: () => streamsHost.stopAll() } : {}),
  };
}

/** Ends the process with a code. Plain Node uses process.exit; the Electron host passes its own. */
export type CliExit = (code: number) => void;

/**
 * Runs the CLI as a whole process: exit code from runCli, 130 on Ctrl C.
 * Stops what the host started (`host.close`, the stream server), waits for
 * stdout to drain so piped output is never cut short, then calls `exit`
 * (process.exit by default).
 */
export async function cliMain(argv: string[], host?: CliHost, exit: CliExit = (code) => process.exit(code)): Promise<void> {
  const close = () => host?.close?.().catch(() => undefined) ?? Promise.resolve();
  process.on("SIGINT", () => void close().finally(() => exit(EXIT.interrupted)));
  const code = await runCli(argv, defaultIo, host);
  await close();
  const drain = (stream: NodeJS.WriteStream) => new Promise<void>((resolve) => stream.write("", () => resolve()));
  await Promise.all([drain(process.stdout), drain(process.stderr)]);
  exit(code);
}
