/**
 * The `wyze` backend: Cam UI's Backend over the Wyze client (client.ts).
 * See docs/architecture/backends.md#wyze and docs/architecture/wyze-client.md.
 *
 * The setup spec, the capabilities, the shared context (client, secrets,
 * clock) and the stored-section shape live here; sign-in, status and the
 * account are in auth.ts and account.ts (M3.6).
 * Cameras and sources (M3.7) are in cameras.ts and sources.ts; controls
 * and settings (M4.2) in controls.ts and properties.ts; events (M5.9) in
 * events.ts.
 *
 * Hotspot: small edits by the Wyze stories.
 */

import { randomUUID } from "node:crypto";

import type { Backend, SetupSpec } from "../../backend";
import type * as M from "../../model";
import type { BrandDeps } from "../index";
import { wyzeAccountInfo, wyzeStatus } from "./account";
import { createWyzeAuth } from "./auth";
import { type RequestLogEntry, WyzeClient, type WyzeHosts, type WyzeTokens } from "./client";
import { listCameras } from "./cameras";
import { createWyzeControls } from "./controls";
import { BRAND } from "./errors";
import { listEvents, wyzeEvent, wyzeEventMedia } from "./events";
import type { RateLimiter } from "./limiter";
import { createWyzeStreamSource, listSources } from "./sources";
import { wyzeThumbnail } from "./thumbnails";

export const WYZE_LABEL = "Wyze";

/** The sign-in form (sign-in.md): email and password, then the developer API key. */
export const WYZE_SETUP: SetupSpec = {
  kind: "account",
  fields: [
    { name: "email", label: "Email", secret: false },
    { name: "password", label: "Password", secret: true, hint: "Used once to sign in. Never stored." },
    { name: "keyId", label: "Key ID", secret: false, hint: "From the Wyze developer console." },
    { name: "apiKey", label: "API Key", secret: true, hint: "From the Wyze developer console." },
  ],
  secondFactor: true,
};

/**
 * Every capability a Wyze camera can have: the stream server's, and the
 * controls in the property map (properties.ts) behind `setProperty` and
 * `runAction` (controls.ts). Each camera gets only its model's.
 */
export const WYZE_CAPABILITIES: readonly M.Capability[] = [
  "quality",
  "stream_path",
  "snapshot",
  "talk",
  "power",
  "restart",
  "notifications",
  "motion_detection",
  "siren",
  "floodlight",
  // Cam Pan v3 only (models.ts); the stream server pans it, not the Wyze API.
  "ptz",
  // Models the capture (2026-12-06) shows events for (models.ts `events`): get_event_list and its media.
  "events",
  "event_clips",
];

/**
 * What the backend keeps in the brand's SecretStore section. Never the
 * password. Camera connection details (M3.7) go under `cameras`.
 */
export type WyzeStored = {
  tokens?: WyzeTokens;
  keyId?: string;
  apiKey?: string;
  /** The install's random phone id, sent with every app request. */
  phoneId?: string;
  /** Account label for people (the email). */
  account?: string;
  /** ISO time the session started. */
  since?: string;
  /** The install's key for camera ids (cameras.ts `cameraId`). Kept across sign-out so ids and their settings stay. */
  idKey?: string;
  /** Connection details per camera id (cameras.ts `WyzeConnection`). */
  cameras?: Record<string, import("./cameras").WyzeConnection>;
};

export type WyzeBackendDeps = BrandDeps & {
  /** Dev and tests: the fake Wyze server's hosts. */
  hosts?: Partial<WyzeHosts>;
  /** Settings: an app-like User-Agent to send instead of the default. */
  userAgent?: string | null;
  /** Tests: waits between query retries. */
  retryBackoffMs?: readonly number[];
  /** Tests: a request budget other than Wyze's 30 a minute. */
  limiter?: RateLimiter;
  onLog?: (entry: RequestLogEntry) => void;
};

/** What the area modules (auth.ts, cameras.ts, sources.ts) share. */
export type WyzeContext = {
  /**
   * The client, built on first use from the stored section: its tokens (so a
   * restart stays signed in and refreshes as usual) and the install's phone
   * id (made and saved the first time).
   */
  client(): Promise<WyzeClient>;
  deps: WyzeBackendDeps;
  clock: () => number;
  /** The stored section, or an empty one. */
  load(): Promise<WyzeStored>;
  /** Merges into the stored section and saves it. */
  save(patch: Partial<WyzeStored>): Promise<M.SessionStorageKind>;
  /** Sign-out: ends the client's session, forgets the cached section and clears the stored one but the id key. */
  reset(): Promise<void>;
};

export function createWyzeContext(deps: WyzeBackendDeps, reconcile?: (connections?: WyzeStored["cameras"]) => void): WyzeContext {
  const clock = deps.clock ?? Date.now;
  let cache: WyzeStored | null = null;
  const load = async (): Promise<WyzeStored> => {
    cache ??= ((await deps.secrets.load()) as WyzeStored | null) ?? {};
    return cache;
  };
  const save = async (patch: Partial<WyzeStored>): Promise<M.SessionStorageKind> => {
    const next = { ...(await load()), ...patch };
    for (const key of Object.keys(next) as (keyof WyzeStored)[]) if (next[key] === undefined) delete next[key];
    if ("cameras" in patch) reconcile?.(patch.cameras);
    cache = next;
    return deps.secrets.save(next);
  };
  let built: Promise<WyzeClient> | null = null;
  const client = (): Promise<WyzeClient> => {
    built ??= (async () => {
      const stored = await load();
      let phoneId = stored.phoneId;
      if (!phoneId) {
        phoneId = randomUUID();
        await save({ phoneId });
      }
      return new WyzeClient({
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
        clock,
        ...(deps.hosts ? { hosts: deps.hosts } : deps.fakeOrigin ? { hosts: { auth: deps.fakeOrigin, app: deps.fakeOrigin, appCore: deps.fakeOrigin } } : {}),
        identity: { phoneId, ...(deps.userAgent ? { userAgent: deps.userAgent } : {}) },
        ...(deps.retryBackoffMs ? { retryBackoffMs: deps.retryBackoffMs } : {}),
        ...(deps.limiter ? { limiter: deps.limiter } : {}),
        ...(deps.onLog ? { onLog: deps.onLog } : {}),
        tokens: stored.tokens ?? null,
        onTokens: async (tokens) => {
          await save(tokens ? { tokens } : { tokens: undefined, cameras: undefined });
        },
      });
    })();
    built.catch(() => {
      built = null;
    });
    return built;
  };
  const reset = async (): Promise<void> => {
    reconcile?.();
    // Keep handing out the ending client until the old credentials are gone.
    // A concurrent read must never build a second client from those tokens.
    const idKey = (await load()).idKey;
    if (built) await (await built.catch(() => null))?.logout();
    cache = idKey ? { idKey } : {};
    await deps.secrets.clear();
    if (idKey) await save({ idKey });
    built = null;
  };
  return { client, deps, clock, load, save, reset };
}

export function createWyzeBackend(deps: WyzeBackendDeps): Backend {
  const ctx = createWyzeContext(deps, (connections) => controls.settings.reconcile(connections));
  const auth = createWyzeAuth(ctx);
  const controls = createWyzeControls(ctx);
  const streamSource = createWyzeStreamSource(ctx);

  return {
    brand: BRAND,
    label: WYZE_LABEL,
    setup: WYZE_SETUP,
    capabilities: WYZE_CAPABILITIES,

    login: (fields) => auth.login(fields),
    verify: (code) => auth.verify(code),
    logout: () => auth.logout(),
    status: () => wyzeStatus(ctx, auth.pending()),
    accountInfo: () => wyzeAccountInfo(ctx),
    // get_object_list mapped to Camera, cameras only; stores their connection details.
    // Settings from each camera's get_device_Info property_list (cached).
    cameras: async (opts) => opts?.connectionsOnly ? listCameras(ctx) : controls.withSettings(await listCameras(ctx)),
    // wyze:// URLs for supported cameras, from the stored connection details.
    sources: (opts) => listSources(ctx, opts?.fresh),
    // One fresh source per camera and path: get-streams mapped to kvs: for WebRTC (kvs.ts), single-flight per camera.
    streamSource,
    // camera.snapshot's fallback: the latest cloud thumbnail from the list (thumbnails.ts).
    thumbnail: (id) => wyzeThumbnail(ctx, id),
    settings: controls.settings.readers,
    canRecheckSettings: async () => (await ctx.client()).limiter.hasSpareBudget(),
    // set_property and run_action as the property map says; writes are never retried.
    setProperty: (id, prop, value) => controls.setProperty(id, prop, value),
    runAction: (id, action) => controls.runAction(id, action),
    // get_event_list on app-core, signed; media URLs read again per fetch, never kept (events.ts).
    events: (query) => listEvents(ctx, query),
    // Event by id, sharing concurrent lookups (events.ts `lookup`).
    event: (id) => wyzeEvent(ctx, id),
    eventMedia: (id, kind) => wyzeEventMedia(ctx, id, kind),
  };
}
