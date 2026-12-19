/**
 * The engine: the only way state changes, a brand is called or a camera is
 * touched. Surfaces call `execute(id, params)`; it looks up the spec, checks
 * the surface and access, validates params, resolves the `camera` Ref,
 * checks the camera has the command's `needs` capability (`not_supported`
 * before any confirm), enforces confirmation, runs the command (through a
 * small query cache, with writes serialised per camera) and returns
 * `{ ok, result }` or `{ ok: false, error }`. It never throws.
 * See docs/architecture/commands.md.
 */

import { accessControl } from "./access";
import { secretShaped } from "./audit";
import type { Backend } from "./backend";
import { CommandError, type ExecuteError, type ExecuteResult, toExecuteError } from "./errors";
import type { AppSettings, Camera, CameraId, Effect, HostEvent } from "./model";
import { TTL, type Topic, WRITE_SETTLE_SEC } from "./poll";
import { type CommandInfo, createRegistry, type RegisteredCommand } from "./registry";
import { type AnyCommand, type CommandContext, type HostInfo, needsConfirm, type RefCandidate, type SettingsStore, type Surface } from "./spec";
import { noStreams, type StreamServer } from "./streams";

/** One finished `execute`, for the audit log (M1.5). Never the result. */
export type ExecutedRecord = {
  time: number;
  surface: Surface;
  id: string;
  /** null for an unknown command id. */
  effect: Effect | null;
  params: unknown;
  outcome: ExecuteResult;
};

export type EngineOptions = {
  /** Every active backend: the registered brands, or the demo backend alone. */
  backends: Backend[];
  /** The stream server client. Default: none yet (`noStreams`). */
  streams?: StreamServer;
  /** Defaults to every spec in src/core/commands. */
  commands?: AnyCommand[];
  /** Defaults to an in-memory store. */
  settings?: SettingsStore;
  surface?: Surface;
  host?: Partial<HostInfo>;
  /** Epoch ms; injectable for tests. */
  clock?: () => number;
  /**
   * Access check for the CLI and MCP (security.md#access-levels), run after
   * lookup and before validation: a message answers `access_denied`, null
   * lets the call through. Default: everything allowed.
   */
  authorize?(command: RegisteredCommand, surface: Surface): Promise<string | null>;
  /** Called after every `execute` (the audit log). A failure never fails the command. */
  onExecuted?(record: ExecutedRecord): Promise<void>;
};

/** How one `execute` call runs, beside its params. */
export type ExecuteOptions = {
  /** For a query: skip the cached answer and read again. Ignored for writes. */
  fresh?: boolean;
};

/** Host-only restriction on a pending operation. Never accepted from renderer options. */
type DispatchGuard = (camera: CameraId | undefined) => boolean | Promise<boolean>;

export interface Engine {
  readonly backends: readonly Backend[];
  readonly surface: Surface;
  execute<R = unknown>(id: string, params?: unknown, options?: ExecuteOptions, guard?: DispatchGuard): Promise<ExecuteResult<R>>;
  /** For listing commands whose explicit access requirement also applies in demo. */
  canExecute(id: string): Promise<boolean>;
  /** The registry as JSON for this engine's surface: window.cam.commands(), `cam-ui commands` and MCP. */
  commands(): CommandInfo[];
  /** Host events (session.changed, demo.changed). Returns an unsubscribe. */
  onEvent(listener: (event: HostEvent) => void): () => void;
}

// ---------------------------------------------------------------------------
// Settings

export const DEFAULT_SETTINGS: AppSettings = {
  autoUpdate: true,
  updateChannel: "latest",
  groups: [],
  cameras: {},
  snapshotDir: null,
  cliAccess: "full",
  mcpAccess: "changes",
  revealSecrets: false,
  allowImages: false,
};

/** Settings kept in memory, for tests and hosts without a config dir. */
export function memorySettings(initial: Partial<AppSettings> = {}): SettingsStore {
  let current: AppSettings = { ...DEFAULT_SETTINGS, ...initial };
  return {
    get: async () => current,
    update: async (patch) => {
      current = { ...current, ...patch };
      return current;
    },
  };
}

// ---------------------------------------------------------------------------
// Query cache

type CacheEntry = { promise: Promise<unknown>; topic: Topic; expires: number };

function createCache(now: () => number) {
  const entries = new Map<string, CacheEntry>();
  /** Topic to the future times at which data fetched before them becomes stale. */
  const staleAt = new Map<Topic, number[]>();
  return {
    /** A fresh lookup skips completed entries. Concurrent connection lookups may share pending work. */
    get<T>(key: string, topic: Topic, ttlSec: number, load: () => Promise<T>, fresh = false, sharePending = false): Promise<T> {
      const hit = entries.get(key);
      if (hit && (!fresh || (sharePending && hit.expires === Infinity)) && now() < hit.expires) return hit.promise as Promise<T>;
      const fetchedAt = now();
      const entry: CacheEntry = { promise: load(), topic, expires: Number.POSITIVE_INFINITY };
      entries.set(key, entry);
      entry.promise.then(
        () => {
          const marks = (staleAt.get(topic) ?? []).filter((t) => t > now());
          if (marks.length) staleAt.set(topic, marks);
          else staleAt.delete(topic);
          const cap = Math.min(Number.POSITIVE_INFINITY, ...marks.filter((t) => t > fetchedAt));
          entry.expires = Math.min(entry.expires, fetchedAt + ttlSec * 1000, cap);
        },
        () => {
          if (entries.get(key) === entry) entries.delete(key);
        },
      );
      return entry.promise as Promise<T>;
    },
    invalidate(topics: Topic[], at: number) {
      for (const topic of topics) {
        if (at > now()) staleAt.set(topic, [...(staleAt.get(topic) ?? []).filter((t) => t > now() && t !== at), at]);
        for (const e of entries.values()) if (e.topic === topic) e.expires = Math.min(e.expires, at);
      }
    },
    clear() {
      entries.clear();
      staleAt.clear();
    },
  };
}

const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, val: unknown) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : val,
  );

// ---------------------------------------------------------------------------
// Refs

const norm = (s: string) => s.trim().toLowerCase();

/** An id or exact case-insensitive name to one id. No match or several: bad_params (with the matches). */
export function matchRef(ref: string, candidates: RefCandidate[], kind = "item"): string {
  const want = norm(ref);
  const byId = candidates.filter((c) => norm(c.id) === want);
  if (byId.length === 1 && byId[0]) return byId[0].id;
  const byName = candidates.filter((c) => c.names.some((n) => typeof n === "string" && norm(n) === want));
  const ids = [...new Set(byName.map((c) => c.id))];
  if (ids.length === 1 && ids[0]) return ids[0];
  // A source URL pasted instead of a name must not travel back in an error.
  if (secretShaped(ref)) throw new CommandError("bad_params", `Use a ${kind} id or exact name.`);
  if (ids.length > 1) {
    const matches = byName.map((c) => ({ id: c.id, name: c.names.find((n): n is string => typeof n === "string") ?? c.id }));
    throw new CommandError("bad_params", `"${ref}" matches ${ids.length} ${kind}s; use an id.`, { matches });
  }
  throw new CommandError("bad_params", `No ${kind} matches "${ref}".`);
}

// ---------------------------------------------------------------------------
// Engine

type CameraIndex = { cameras: Camera[]; owner: Map<CameraId, Backend> };

export function createEngine(opts: EngineOptions): Engine {
  const backends = [...opts.backends];
  const streams = opts.streams ?? noStreams;
  const now = opts.clock ?? Date.now;
  const settings = opts.settings ?? memorySettings();
  const surface = opts.surface ?? "ui";
  const demo = opts.host?.demo ?? backends.some((b) => b.brand === "demo");
  const host: HostInfo = { version: "0.0.0", electron: null, configDir: null, keychainName: null, ...opts.host, demo };
  const registry = createRegistry(opts.commands, { demo });
  const cache = createCache(now);
  const listeners = new Set<(e: HostEvent) => void>();
  const writeQueues = new Map<string, Promise<unknown>>();

  // The window polls camera.list independently of local video. A slow
  // refresh must not hold every healthy viewer behind a network request.
  // Only a finished list from the current session may resolve local IDs.
  let playbackIndex: CameraIndex | undefined;
  let indexGeneration = 0;
  let session = 0;
  const revisions = new Map<CameraId, number>();
  const changed = (id: CameraId) => revisions.set(id, (revisions.get(id) ?? 0) + 1);
  const forgetPlayback = () => {
    playbackIndex = undefined;
    indexGeneration++;
  };

  const emit = (event: HostEvent) => {
    if (event.type === "session.changed") {
      session++;
      revisions.clear();
      forgetPlayback();
      cache.clear();
    }
    for (const l of listeners) {
      try {
        l(event);
      } catch {
        // A listener failing must not break the command.
      }
    }
  };

  /** Every camera from every signed-in backend, with the backend that listed it. */
  const cameraIndex = (fresh = false, connectionsOnly = false, sharePending = false): Promise<CameraIndex> =>
    cache.get(
      connectionsOnly ? "cameras|connections" : "cameras|index",
      "cameras",
      TTL.cameras,
      async () => {
        const generation = connectionsOnly ? undefined : ++indexGeneration;
        const owner = new Map<CameraId, Backend>();
        const cameras: Camera[] = [];
        for (const backend of backends) {
          if (!(await backend.status()).signedIn) continue;
          for (const camera of await backend.cameras(connectionsOnly ? { connectionsOnly: true } : undefined)) {
            if (owner.has(camera.id)) continue;
            owner.set(camera.id, backend);
            cameras.push(camera);
          }
        }
        const index = { cameras, owner };
        if (surface === "ui" && generation === indexGeneration) playbackIndex = index;
        return index;
      },
      fresh,
      sharePending,
    );

  /** For one execute: the first camera read is fresh when the caller asked for fresh data. */
  type Reader = { fresh: boolean; local?: CameraIndex; assertCurrent?: () => void };
  const readIndex = (reader: Reader): Promise<CameraIndex> => {
    if (reader.local) return Promise.resolve(reader.local);
    const fresh = reader.fresh;
    reader.fresh = false;
    return cameraIndex(fresh);
  };

  const resolveCamera = async (ref: string, reader: Reader = { fresh: false }): Promise<Camera> => {
    const { cameras } = await readIndex(reader);
    const local = (await settings.get()).cameras;
    const candidates = cameras.map((c) => ({ id: c.id, names: [c.name, local[c.id]?.name] }));
    const id = matchRef(ref, candidates, "camera");
    const camera = cameras.find((c) => c.id === id);
    if (!camera) throw new CommandError("bad_params", `No camera matches "${ref}".`);
    return camera;
  };

  const requireCapability: CommandContext["require"] = (camera, capability) => {
    if (!camera.capabilities.includes(capability)) {
      throw new CommandError("not_supported", `${camera.name} does not support this (it needs ${capability.replace(/_/g, " ")}).`, { capability });
    }
  };

  const access = accessControl(settings, surface);
  async function authorize(cmd: RegisteredCommand) {
    const denied = await opts.authorize?.(cmd, surface);
    if (denied) return denied;
    // Explicit Full-only commands honor settings even on an otherwise unrestricted demo host.
    return cmd.spec.access === "full" ? access.authorize(cmd, surface) : null;
  }

  const makeContext = (camera: Camera | null, reader: Reader, cmd: RegisteredCommand, cameraRef: unknown, guard?: DispatchGuard): CommandContext => ({
    cameraRef: typeof cameraRef === "string" ? cameraRef : undefined,
    reauthorize: async () => {
      const denied = await authorize(cmd);
      if (denied || (guard && !await guard(camera?.id))) {
        throw new CommandError("access_denied", denied || "The request is no longer authorized. Check the target and access.");
      }
      reader.assertCurrent?.();
    },
    backends,
    streams,
    settings,
    surface,
    host,
    camera,
    assertCurrent: () => reader.assertCurrent?.(),
    cameras: async () => (await readIndex(reader)).cameras,
    backendFor: async (id) => {
      const owner = (await readIndex(reader)).owner.get(id);
      if (!owner) throw new CommandError("bad_params", `No camera matches "${id}".`);
      return owner;
    },
    backend: (brand) => {
      const found = backends.find((b) => b.brand === brand);
      if (!found) throw new CommandError("bad_params", `No ${brand} account is set up.`);
      return found;
    },
    resolve: (ref) => resolveCamera(ref, reader),
    require: requireCapability,
    match: matchRef,
    now,
    invalidate: (topics, atMs) => cache.invalidate(topics, atMs ?? now()),
    emit,
  });

  const runCommand = async (cmd: RegisteredCommand, params: Record<string, unknown>, fresh: boolean, guard?: DispatchGuard): Promise<unknown> => {
    const { spec, scope } = cmd;
    const { confirm, ...rest } = params as { confirm?: boolean } & Record<string, unknown>;

    // A fresh query reads the camera list again too.
    const reader: Reader = { fresh: fresh && spec.effect === "query" };
    const started = session;
    const assertSession = () => {
      if (started !== session) throw new CommandError("not_signed_in", "The account changed. Reload camera settings.");
    };
    if (spec.cameraSettings) {
      // A settings query has no engine result cache. Its backend owns the
      // underlying device read and can share it with other groups.
      if (fresh && spec.effect === "query") rest.fresh = true;
      reader.local = await cameraIndex(rest.fresh === true, true, true);
      assertSession();
    }
    // Local playback and controls already bound to the camera session
    // must keep working while account reads wait for a cloud budget slot.
    // Names, unknown IDs, explicit refreshes and cloud writes resolve normally.
    const localSession = spec.id === "stream.status" || spec.id === "stream.connect" ||
      (spec.id === "stream.restart" && rest.cached === true) ||
      (spec.id === "stream.quality.set" && rest.save === false) ||
      spec.id.startsWith("camera.ptz.") || spec.id.startsWith("stream.talk.");
    if (!fresh && playbackIndex && localSession &&
        (rest.camera === undefined || (typeof rest.camera === "string" && playbackIndex.owner.has(rest.camera)))) {
      reader.local = playbackIndex;
    }
    // Ref resolution, then the capability check, before any confirm or backend call.
    let camera: Camera | null = null;
    if (scope === "camera" && typeof rest.camera === "string") {
      camera = await resolveCamera(rest.camera, reader);
      rest.camera = camera.id;
      if (spec.needs) requireCapability(camera, spec.needs);
    }
    const ctx = makeContext(camera, reader, cmd, params.camera, guard);
    if (spec.cameraSettings) assertSession();

    if (needsConfirm(spec.effect) && confirm !== true) {
      const fallback =
        spec.effect === "destructive"
          ? `${spec.label}: this cannot be undone. Pass confirm: true to continue.`
          : `${spec.label}: this stops a camera watching or disturbs people near it. Pass confirm: true to continue.`;
      const message = spec.confirmMessage ? await spec.confirmMessage(ctx, rest) : fallback;
      throw new CommandError("needs_confirm", message);
    }
    if (spec.confirmWhen && confirm !== true) {
      const message = await spec.confirmWhen(ctx, rest);
      if (message) throw new CommandError("needs_confirm", message);
    }

    if (spec.effect === "query") {
      if (spec.cameraSettings && camera) {
        const id = camera.id;
        const revision = revisions.get(id);
        reader.assertCurrent = () => {
          assertSession();
          if (revisions.get(id) !== revision) throw new CommandError("brand_error", "Settings changed. Refresh to see the current values.");
        };
        const answer = await spec.run(ctx, rest);
        ctx.assertCurrent();
        // A deliberate refresh also supersedes the wall's summary.
        if (rest.fresh) cache.invalidate(["cameras"], now());
        return answer;
      }
      const ttl = spec.topic ? TTL[spec.topic] : 0;
      if (!spec.topic || spec.sensitive || ttl <= 0) return spec.run(ctx, rest);
      const key = `${spec.topic}|${spec.id}|${stableJson(rest)}`;
      return cache.get(key, spec.topic, ttl, () => spec.run(ctx, rest), fresh);
    }

    const queueKey = camera?.id ?? "_";
    const previous = writeQueues.get(queueKey) ?? Promise.resolve();
    const result = previous.then(async () => {
      if (!spec.cameraSettings || !camera) return spec.run(ctx, rest);
      assertSession();
      reader.assertCurrent = assertSession;
      const owner = reader.local?.owner.get(camera.id);
      reader.local = await cameraIndex(true, true);
      assertSession();
      const current = reader.local.cameras.find((c) => c.id === camera.id);
      if (!current || reader.local.owner.get(camera.id) !== owner || current.model !== camera.model) {
        throw new CommandError("bad_params", "The camera changed. Reload camera settings.");
      }
      if (spec.needs) requireCapability(current, spec.needs);
      // A host can revoke access while this setting waits behind another write.
      if (opts.authorize) {
        const denied = await authorize(cmd);
        assertSession();
        if (denied) throw new CommandError("access_denied", denied);
      }
      changed(current.id);
      return spec.run(makeContext(current, reader, cmd, params.camera, guard), rest);
    });
    writeQueues.set(
      queueKey,
      result.catch(() => undefined),
    );
    try {
      const answer = await result;
      if (spec.cameraSettings) assertSession();
      return answer;
    } finally {
      if (spec.cameraSettings && camera && started === session) changed(camera.id);
      // Also after a failure: a write that timed out may still have landed.
      if (spec.invalidates?.length) {
        const at = now();
        // A restart or settings write invalidates metadata, but leaves
        // membership and power unchanged. Keep the last completed list for
        // local viewers while discarding older refreshes already in flight.
        if (spec.invalidates.includes("cameras")) {
          const sameDevices = spec.id === "camera.restart" || (spec.id.startsWith("camera.") && spec.id.endsWith(".set"));
          if (sameDevices) indexGeneration++;
          else forgetPlayback();
        }
        cache.invalidate(spec.invalidates, at);
        cache.invalidate(spec.invalidates, at + WRITE_SETTLE_SEC * 1000);
      }
    }
  };

  async function executeOnce<R>(id: string, params: unknown, fresh: boolean, guard?: DispatchGuard): Promise<ExecuteResult<R>> {
    const started = session;
    const cmd = registry.get(id);
    if (!cmd || !cmd.surfaces.includes(surface)) return { ok: false, error: { code: "unknown_command", message: `Unknown command "${id}".` } };

    if (opts.authorize || cmd.spec.access === "full") {
      try {
        const refused = await authorize(cmd);
        if (refused) return { ok: false, error: { code: "access_denied", message: refused } };
      } catch (err) {
        return { ok: false, error: toExecuteError(err) };
      }
    }

    const parsed = cmd.schema.safeParse(params ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message }));
      const first = issues[0];
      const message = first ? `Invalid params: ${first.path ? `${first.path}: ` : ""}${first.message}` : "Invalid params.";
      return { ok: false, error: { code: "bad_params", message, detail: { issues } } };
    }

    if (cmd.spec.cameraSettings && started !== session) {
      return { ok: false, error: { code: "not_signed_in", message: "The account changed. Reload camera settings." } };
    }
    try {
      const result = (await runCommand(cmd, parsed.data as Record<string, unknown>, fresh, guard)) as R;
      return { ok: true, result };
    } catch (err) {
      const error: ExecuteError = toExecuteError(err);
      if (started === session && error.code === "not_signed_in" && !(err instanceof CommandError)) {
        // A backend found its session dead: drop every cached answer.
        forgetPlayback();
        cache.clear();
        const brand = error.detail?.brand;
        if (brand) emit({ type: "session.changed", brand, state: "signed_out", storage: "memory" });
      }
      return { ok: false, error };
    }
  }

  return {
    backends,
    surface,
    commands: () => registry.describe(surface),
    async canExecute(id) {
      const command = registry.get(id);
      return !!command?.surfaces.includes(surface) && !(await authorize(command));
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async execute<R>(id: string, params?: unknown, options?: ExecuteOptions, guard?: DispatchGuard): Promise<ExecuteResult<R>> {
      let outcome: ExecuteResult<R>;
      try {
        outcome = await executeOnce<R>(id, params, options?.fresh === true, guard);
      } catch (err) {
        // Belt and braces: execute never throws to a surface.
        outcome = { ok: false, error: toExecuteError(err) };
      }
      if (opts.onExecuted) {
        const effect = registry.get(id)?.spec.effect ?? null;
        await opts.onExecuted({ time: now(), surface, id, effect, params, outcome }).catch(() => undefined);
      }
      return outcome;
    },
  };
}
