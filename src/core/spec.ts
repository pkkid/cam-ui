/**
 * The command spec and the context a command runs with. One file per area in
 * src/core/commands/<area>.ts exports `commands`, an array of specs built with
 * `defineCommand`. See docs/architecture/commands.md#the-spec.
 *
 * Hotspot owned by M1.1: later stories add only small additive edits.
 */

import { z } from "zod";
import type { Backend, Picture } from "./backend";
import type { AppSettings, BrandId, Camera, CameraId, Capability, Effect, HostEvent, InstallKind, UpdateStatus } from "./model";
import type { Topic } from "./poll";
import type { StreamServer } from "./streams";

export type { Effect } from "./model";
export type { Topic } from "./poll";

export type Scope = "camera" | "account" | "app";
export type Surface = "ui" | "cli" | "mcp";
export const SURFACES: readonly Surface[] = ["ui", "cli", "mcp"];

export type RefCandidate = { id: string; names: (string | null | undefined)[] };

/**
 * App settings persisted by the engine (settings.json). Never a secret.
 * M1.7 implements the file store in src/core/settings.ts; the engine's
 * default is in memory (`memorySettings`).
 */
export interface SettingsStore {
  get(): Promise<AppSettings>;
  update(patch: Partial<AppSettings>): Promise<AppSettings>;
  /** Reads the store again, for a value another process may have changed (the access levels). Default `get`. */
  reload?(): Promise<AppSettings>;
}

/**
 * What only the Cam UI window can do. The Electron host gives these to the
 * window's engine; the CLI and MCP hosts give none, so commands that need
 * them answer `bad_params` there (`HOST_ONLY`).
 */
export type HostActions = {
  update?: {
    status(): Promise<UpdateStatus>;
    check(): Promise<UpdateStatus>;
    install(): Promise<void>;
  };
  relaunch?: {
    /** Restarts Cam UI in or out of demo mode. */
    demo(enabled: boolean): Promise<void>;
  };
};

export const HOST_ONLY = "Only in the Cam UI window.";

/**
 * Pictures from the host, for `camera.snapshot` (src/main/snapshot.ts). The
 * window's engine reads its own `<video>`; a CLI or MCP engine asks the
 * open window over a local connection. Hosts without a window give none.
 */
export type HostImages = {
  /** A full-quality frame of the camera from the Cam UI window while it plays it, else null. Never throws. */
  live?(camera: CameraId): Promise<Picture | null>;
  /** Where snapshots go when no folder is chosen (the OS Pictures folder's "Cam UI"). */
  defaultDir?: string;
};

/** What the host tells the engine about itself, for About and `cam-ui status`. */
export type HostInfo = {
  install?: InstallKind;
  version: string;
  /** null under a plain Node host (tests). */
  electron: string | null;
  configDir: string | null;
  keychainName: string | null;
  /** True when the demo backend replaces every brand. */
  demo: boolean;
  actions?: HostActions;
  images?: HostImages;
};

export interface CommandContext {
  /** Every active backend: the registered brands, or demo alone. */
  readonly backends: readonly Backend[];
  /** The stream server client. */
  readonly streams: StreamServer;
  readonly settings: SettingsStore;
  readonly surface: Surface;
  readonly host: HostInfo;
  /** The camera the `camera` param resolved to, for camera-scoped commands that take one; else null. */
  readonly camera: Camera | null;
  /** Original camera selection, before resolving it to an id. */
  readonly cameraRef?: string;
  /** Recheck this command's access and initiating surface just before dispatch. */
  reauthorize(): Promise<void>;
  /** A settings operation must still belong to the same account and camera revision. */
  assertCurrent(): void;
  /** Every camera from every signed-in backend (cached under the `cameras` topic). */
  cameras(): Promise<Camera[]>;
  /** The backend that lists this camera. Unknown: bad_params. */
  backendFor(camera: CameraId): Promise<Backend>;
  /** The backend for a brand id. Unknown or inactive: bad_params. */
  backend(brand: BrandId): Backend;
  /** A camera id or exact case-insensitive name (brand or local) to its camera. No match or several: bad_params. */
  resolve(ref: string): Promise<Camera>;
  /** Throws not_supported unless the camera has the capability. For commands that find their camera some other way (an event's camera). */
  require(camera: Camera, capability: Capability): void;
  /** Same matching rules against any list. */
  match(ref: string, candidates: RefCandidate[], kind?: string): string;
  /** Epoch ms from the engine clock. */
  now(): number;
  /** Marks cached topics stale now, or at `atMs`. */
  invalidate(topics: Topic[], atMs?: number): void;
  /** Sends a host event to listeners (the window). Never brand data, a token or a key. */
  emit(event: HostEvent): void;
}

export interface CommandSpec<P extends z.ZodObject = z.ZodObject, R = unknown> {
  /** Dotted lowercase: area.verb or area.object.verb. */
  id: string;
  /** Short sentence case English, the palette label. */
  label: string;
  /** One or two sentences; becomes the MCP tool description. */
  description?: string;
  /** lucide icon name. */
  icon?: string;
  /** zod object schema. The registry adds `confirm` where it applies. */
  params: P;
  effect: Effect;
  /** Default "camera". */
  scope?: Scope;
  /** Default all three. */
  surfaces?: Surface[];
  /** Resolve via the connection list only. Recheck the target inside the camera write queue. */
  cameraSettings?: true;
  /** Query: cache topic it reads. Queries without a topic are not cached. */
  topic?: Topic;
  /** Write: topics to mark stale after success. */
  invalidates?: Topic[];
  /**
   * Camera scope: the capability it needs; null when every camera can.
   * Required (spec.test.ts). When params have `camera`, the engine answers
   * `not_supported` for a camera without it, before confirm or `run`.
   */
  needs?: Capability | null;
  /** The result holds a credential, or a picture from a camera. Never cached. */
  sensitive?: "secret" | "image";
  /** The CLI and MCP need Full access whatever the effect. */
  access?: "full";
  /** Query: poll interval in seconds, from POLL in poll.ts. */
  poll?: number;
  /** Register only when the demo backend is active (`demo.scenario.set`). */
  demoOnly?: true;
  /** needs_confirm message for disruptive and destructive. Default is built from the label and effect. */
  confirmMessage?(ctx: CommandContext, params: z.output<P>): string | Promise<string>;
  /**
   * A `write` that reduces monitoring only in some cases (motion detection
   * off): the needs_confirm message when this run would, or null. Checked
   * before `run` unless params have `confirm: true`; the registry adds an
   * optional `confirm` param.
   */
  confirmWhen?(ctx: CommandContext, params: z.output<P>): Promise<string | null>;
  run(ctx: CommandContext, params: z.output<P>): Promise<R>;
}

/** Any spec, for lists of specs with different params and results. */
export type AnyCommand = CommandSpec<any, any>;

/** Identity helper that infers params and result types. */
export function defineCommand<P extends z.ZodObject, R>(spec: CommandSpec<P, R>): CommandSpec<P, R> {
  return spec;
}

/** A Ref param: an id or an exact, case-insensitive name. */
export function ref(kind: string) {
  return z.string().trim().min(1).describe(`A ${kind} id or exact name (case-insensitive).`);
}

/** The `camera` param every camera-scoped command that acts on one camera declares. */
export const cameraParam = ref("camera");

/** Added by the registry to every disruptive and destructive command. Only true passes. */
export const confirmParam = z.boolean().optional().describe("Must be true to run this command.");

/** Added by the registry to writes with `confirmWhen`. Only needed when the run would reduce monitoring. */
export const confirmWhenParam = z
  .boolean()
  .optional()
  .describe("Must be true when this run would stop a camera watching or alerting (the command answers needs_confirm saying why).");

export const needsConfirm = (effect: Effect): boolean => effect === "disruptive" || effect === "destructive";

/** Command id rule: dotted lowercase, 2 or 3 parts, snake_case words. */
export const COMMAND_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,2}$/;

/**
 * What is wrong with a spec, as messages; empty when it is fine. The registry
 * refuses a spec with problems at startup, and spec.test.ts runs this over
 * every command.
 */
export function specProblems(spec: AnyCommand): string[] {
  const out: string[] = [];
  const id = spec.id || "(no id)";
  if (!COMMAND_ID.test(spec.id)) out.push(`Bad command id "${id}"`);
  if (!spec.label) out.push(`Command ${id} has no label`);
  if (!(spec.params instanceof z.ZodObject)) {
    out.push(`Command ${id} params must be a z.object`);
    return out;
  }
  const scope: Scope = spec.scope ?? "camera";
  if (scope === "camera" && spec.needs === undefined) out.push(`Command ${id} is camera-scoped and must declare needs (null when every camera can)`);
  if (scope !== "camera" && spec.needs) out.push(`Command ${id}: needs is for camera-scoped commands`);
  if (spec.confirmWhen && spec.effect !== "write") out.push(`Command ${id}: confirmWhen is for writes; ${spec.effect} commands always confirm`);
  if ("confirm" in spec.params.shape) out.push(`Command ${id} must not declare "confirm"; the registry adds it`);
  if (spec.surfaces && spec.surfaces.length === 0) out.push(`Command ${id} has no surfaces`);
  return out;
}
