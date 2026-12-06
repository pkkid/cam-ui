/**
 * The `wyze` backend: Cam UI's Backend over the Wyze client (client.ts).
 * See docs/architecture/backends.md#wyze and docs/architecture/wyze-client.md.
 *
 * The setup spec, the capabilities, the shared context (client, secrets,
 * clock) and the stored-section shape live here; sign-in, status and the
 * account are in auth.ts and account.ts (M3.6).
 * Cameras and sources (M3.7) are in cameras.ts and sources.ts.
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
import { BRAND } from "./errors";
import { listSources } from "./sources";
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
 * Every capability a Wyze camera can have in M3. Only capabilities the
 * stream server provides (no backend method behind them); M4 adds the
 * controls with their `setProperty` and `runAction`.
 */
export const WYZE_CAPABILITIES: readonly M.Capability[] = ["quality", "stream_path", "snapshot"];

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

export function createWyzeContext(deps: WyzeBackendDeps): WyzeContext {
  const clock = deps.clock ?? Date.now;
  let cache: WyzeStored | null = null;
  const load = async (): Promise<WyzeStored> => {
    cache ??= ((await deps.secrets.load()) as WyzeStored | null) ?? {};
    return cache;
  };
  const save = async (patch: Partial<WyzeStored>): Promise<M.SessionStorageKind> => {
    const next = { ...(await load()), ...patch };
    for (const key of Object.keys(next) as (keyof WyzeStored)[]) if (next[key] === undefined) delete next[key];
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
        ...(deps.hosts ? { hosts: deps.hosts } : deps.fakeOrigin ? { hosts: { auth: deps.fakeOrigin, app: deps.fakeOrigin } } : {}),
        identity: { phoneId, ...(deps.userAgent ? { userAgent: deps.userAgent } : {}) },
        ...(deps.retryBackoffMs ? { retryBackoffMs: deps.retryBackoffMs } : {}),
        ...(deps.onLog ? { onLog: deps.onLog } : {}),
        tokens: stored.tokens ?? null,
        onTokens: async (tokens) => {
          await save({ tokens: tokens ?? undefined });
        },
      });
    })();
    built.catch(() => {
      built = null;
    });
    return built;
  };
  const reset = async (): Promise<void> => {
    const current = built;
    built = null;
    cache = null;
    const idKey = (await load()).idKey;
    if (current) await (await current.catch(() => null))?.logout();
    cache = null;
    await deps.secrets.clear();
    if (idKey) await save({ idKey });
  };
  return { client, deps, clock, load, save, reset };
}

export function createWyzeBackend(deps: WyzeBackendDeps): Backend {
  const ctx = createWyzeContext(deps);
  const auth = createWyzeAuth(ctx);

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
    cameras: () => listCameras(ctx),
    // wyze:// URLs for supported cameras, from the stored connection details.
    sources: (opts) => listSources(ctx, opts?.fresh),
    // camera.snapshot's fallback: the latest cloud thumbnail from the list (thumbnails.ts).
    thumbnail: (id) => wyzeThumbnail(ctx, id),
  };
}
