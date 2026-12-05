/**
 * "Restart in demo mode" and leaving it (the `relaunch.demo` host action):
 * relaunches Cam UI with or without `--demo`. Everything else on the command line is kept as it was,
 * so `--user-data-dir` (and `CAM_UI_USER_DATA_DIR`) still point at the same
 * config dir. Demo reads its settings from memory (src/main/index.ts) and
 * never opens the session, so entering and leaving
 * demo writes nothing there: the real settings and session stay as they were.
 *
 * Leaving also drops `CAM_UI_DEMO` from the environment the new process
 * inherits, or it would start in demo again. A packaged AppImage relaunches
 * the `.AppImage` file (`APPIMAGE`), not the binary inside its mount, which
 * goes away when this process exits.
 *
 * Under the dev server (`pnpm dev`, which sets `ELECTRON_RENDERER_URL`) a
 * relaunch cannot work: electron-vite exits the moment its Electron child
 * does, taking the dev server with it, so the new window loads a dead URL
 * and stays white. There the switch hands off instead (`handOff`): it starts
 * the new instance as its own child, closes its windows and waits, exiting
 * with the child's code once the new instance quits. `pnpm dev` and its
 * server stay up the whole time.
 */

import type { HostActions } from "../core/spec";

/** The slice of Electron's `app` the switch uses, so tests can stub it. */
export type RelaunchApp = {
  relaunch(options: { args: string[]; execPath?: string }): void;
  exit(code?: number): void;
};

export type DemoSwitchDeps = {
  app: RelaunchApp;
  /** `process.argv`: the executable, then its arguments. */
  argv: readonly string[];
  /** `process.env`; the new process inherits it. */
  env: Record<string, string | undefined>;
  /** Runs `exit` a moment later, so the command's answer reaches the window first. */
  defer?: (fn: () => void) => void;
  /**
   * Dev server only: start a new instance with these arguments as a child,
   * close this one's windows without quitting, and exit with the child's code
   * when it exits. Used instead of relaunch while `ELECTRON_RENDERER_URL` is set.
   */
  handOff?: (args: string[]) => void;
};

export const DEMO_FLAG = "--demo";

/** The arguments for the new process: the current ones without `--demo` (or a login launch's `--hidden`), plus `--demo` once when entering. */
export function relaunchArgs(argv: readonly string[], enabled: boolean): string[] {
  const args = argv.slice(1).filter((a) => a !== DEMO_FLAG && a !== "--hidden");
  return enabled ? [...args, DEMO_FLAG] : args;
}

export function createDemoSwitch(d: DemoSwitchDeps): NonNullable<HostActions["relaunch"]> {
  const defer = d.defer ?? ((fn) => void setTimeout(fn, 150));
  return {
    demo: async (enabled) => {
      if (!enabled) delete d.env.CAM_UI_DEMO;
      if (d.env.ELECTRON_RENDERER_URL && d.handOff) {
        const handOff = d.handOff;
        defer(() => handOff(relaunchArgs(d.argv, enabled)));
        return;
      }
      const execPath = d.env.APPIMAGE || undefined;
      d.app.relaunch({ args: relaunchArgs(d.argv, enabled), ...(execPath ? { execPath } : {}) });
      defer(() => d.app.exit(0));
    },
  };
}
