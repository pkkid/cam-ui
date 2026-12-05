/**
 * The `cam-ui` CLI entry. The Electron host calls `runCli(argv)` for `--cli`
 * (no window) and exits with the code it returns. This is the stub that M1.4
 * fills in (and M1.5 registers `mcp` in); see docs/architecture/cli-and-mcp.md.
 *
 * Registration file: one-line edits by anyone.
 */

export type CliIo = {
  stdout(text: string): void;
  stderr(text: string): void;
};

/** A subcommand gets the full argv (global flags included) and returns an exit code. */
export type Subcommand = (argv: string[], io: CliIo) => Promise<number>;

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

/** Subcommands, one line each, alphabetical: `mcp: runMcp,` */
const subcommands: Record<string, Subcommand> = {};

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const name = argv.find((a) => !a.startsWith("-"));
  const run = name ? subcommands[name] : undefined;
  if (!run) {
    const known = Object.keys(subcommands).sort().join(", ") || "none yet";
    io.stderr(`${name ? `Unknown command "${name}". ` : ""}Usage: cam-ui <command> [options]. Commands: ${known}.\n`);
    return EXIT.usage;
  }
  return run(argv, io);
}
