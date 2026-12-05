/**
 * Test helpers for command tests: run a command through `engine.execute` on a
 * fresh demo engine (demo backend, demo stream server, in-memory settings).
 * Every command test uses these, so each one goes through the same lookup,
 * validation, `needs`, confirm and error mapping as the real surfaces.
 *
 *   const cams = await runOk<Camera[]>("camera.list");
 *   expect((await runErr("camera.get", {})).code).toBe("bad_params");
 *
 * Owned by M1.1. Not imported by app code.
 */

import type { Backend } from "../backend";
import { createDemoBackend, createDemoStreams, isDemoBackend } from "../demo";
import { createEngine, type Engine, type EngineOptions, memorySettings } from "../engine";
import type { ExecuteError, ExecuteResult } from "../errors";
import type { AppSettings } from "../model";
import type { AnyCommand, SettingsStore, Surface } from "../spec";
import type { StreamServer } from "../streams";

export type TestEngineOptions = {
  surface?: Surface;
  /** Initial settings for the in-memory store, or a store. */
  settings?: Partial<AppSettings> | SettingsStore;
  /** Defaults to every registered command. Pass test-only specs here. */
  commands?: AnyCommand[];
  /** Defaults to a fresh demo backend. */
  backend?: Backend;
  /** Defaults to a fresh demo stream server. */
  streams?: StreamServer;
  clock?: () => number;
  authorize?: EngineOptions["authorize"];
};

const isStore = (s: TestEngineOptions["settings"]): s is SettingsStore => typeof (s as SettingsStore | undefined)?.get === "function";

/** A fresh engine on the demo backend. */
export function demoEngine(opts: TestEngineOptions = {}): Engine {
  const backend = opts.backend ?? createDemoBackend();
  return createEngine({
    backends: [backend],
    // The demo stream server shares the demo backend's world, so writes show in stream status.
    streams: opts.streams ?? (isDemoBackend(backend) ? createDemoStreams(backend) : createDemoStreams()),
    settings: isStore(opts.settings) ? opts.settings : memorySettings(opts.settings),
    commands: opts.commands,
    surface: opts.surface ?? "ui",
    clock: opts.clock,
    authorize: opts.authorize,
    host: { demo: true },
  });
}

/** Runs one command on a fresh demo engine (or the one given). */
export function run<R = unknown>(id: string, params?: unknown, engine: Engine = demoEngine()): Promise<ExecuteResult<R>> {
  return engine.execute<R>(id, params);
}

/** Runs one command and returns its result; throws with the error when it fails. */
export async function runOk<R = unknown>(id: string, params?: unknown, engine: Engine = demoEngine()): Promise<R> {
  const res = await engine.execute<R>(id, params);
  if (!res.ok) throw new Error(`${id} failed: ${res.error.code}: ${res.error.message}`);
  return res.result;
}

/** Runs one command and returns its error; throws when it succeeds. */
export async function runErr(id: string, params?: unknown, engine: Engine = demoEngine()): Promise<ExecuteError> {
  const res = await engine.execute(id, params);
  if (res.ok) throw new Error(`${id} succeeded but a failure was expected`);
  return res.error;
}
