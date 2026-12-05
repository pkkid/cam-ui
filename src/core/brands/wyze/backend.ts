/**
 * The `wyze` backend: Cam UI's Backend over the Wyze client (client.ts).
 * See docs/architecture/backends.md#wyze and docs/architecture/wyze-client.md.
 *
 * SKELETON (M3.1). What is real here: the setup spec, the capabilities, the
 * shared context (client, secrets, clock) and the stored-section shape. The
 * methods marked `STUB(M3.6)` (sign-in, status, account) answer
 * `not_supported` until that story fills them with small edits. Cameras and
 * sources (M3.7) are in cameras.ts and sources.ts. Not registered in src/core/brands/index.ts yet: M3.6
 * registers `wyze`.
 *
 * Hotspot: M3.6 and M3.7 edit only their marked stubs.
 */

import { randomUUID } from "node:crypto";

import type { Backend, SetupSpec } from "../../backend";
import { BackendError } from "../../errors";
import type * as M from "../../model";
import type { BrandDeps } from "../index";
import { type RequestLogEntry, WyzeClient, type WyzeHosts, type WyzeTokens } from "./client";
import { listCameras } from "./cameras";
import { BRAND } from "./errors";
import { listSources } from "./sources";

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
export const WYZE_CAPABILITIES: readonly M.Capability[] = ["quality", "stream_path"];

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
        ...(deps.hosts ? { hosts: deps.hosts } : {}),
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
  return { client, deps, clock, load, save };
}

const stub = (story: string): BackendError =>
  new BackendError("not_supported", `Wyze ${story === "M3.6" ? "sign-in" : "cameras"} are not built yet.`, { brand: BRAND });

export function createWyzeBackend(deps: WyzeBackendDeps): Backend {
  const ctx = createWyzeContext(deps);

  return {
    brand: BRAND,
    label: WYZE_LABEL,
    setup: WYZE_SETUP,
    capabilities: WYZE_CAPABILITIES,

    // STUB(M3.6): sign in with the four fields (hashPassword, apiKey headers), answer needs_verification for TOTP or SMS.
    login: async () => {
      throw stub("M3.6");
    },
    // STUB(M3.6): finish the second factor with the code.
    verify: async () => {
      throw stub("M3.6");
    },
    // STUB(M3.6): forget tokens and camera keys (deps.secrets.clear()).
    logout: async () => {
      throw stub("M3.6");
    },
    // STUB(M3.6): signed in from the stored tokens, account label, Key ID last 4, since.
    status: async () => ({
      brand: BRAND,
      signedIn: false,
      pending: false,
      account: null,
      keyIdLast4: null,
      since: null,
      storage: await deps.secrets.storage(),
    }),
    // STUB(M3.6): email, name, Cam Plus (read only).
    accountInfo: async () => {
      throw stub("M3.6");
    },
    // get_object_list mapped to Camera, cameras only; stores their connection details.
    cameras: () => listCameras(ctx),
    // wyze:// URLs for supported cameras, from the stored connection details.
    sources: () => listSources(ctx),
  };
}
