/**
 * auth: sign-in state per brand, sign-in and sign-out. Never a token or key:
 * the key id shows its last 4 characters only. Offered in the window and the
 * CLI, never MCP. `auth.login.start` takes the brand's `SetupSpec` fields in
 * `fields`; a field marked `secret` never reaches a result or an
 * error (and the audit log removes it by name, audit.ts).
 * See docs/architecture/commands.md#auth.
 */

import { z } from "zod";
import type { Backend, SetupSpec } from "../backend";
import { BackendError, CommandError } from "../errors";
import type { AuthStatus, BrandStatus, LoginOutcome } from "../model";
import { POLL, type Topic } from "../poll";
import { type AnyCommand, type CommandContext, defineCommand } from "../spec";

/** Every cache topic, for commands that change who is signed in (demo scenarios, sign-in, sign-out). */
export const ALL_TOPICS: readonly Topic[] = ["account", "cameras", "streams", "events", "settings", "audit"];

/** One line for people about who is signed in. */
function summary(demo: boolean, brands: BrandStatus[], labels: Map<string, string>): string {
  const signedIn = brands.filter((b) => b.signedIn);
  if (demo) {
    const who = signedIn[0]?.account;
    return signedIn.length ? `Demo mode: signed in to the invented demo account${who ? ` (${who})` : ""}. Nothing real is touched.` : "Demo mode: signed out of the demo account.";
  }
  if (brands.length === 0) return "No camera brand is set up yet.";
  if (signedIn.length === 0) return "Not signed in to any camera brand.";
  return `Signed in to ${signedIn.map((b) => `${labels.get(b.brand) ?? b.brand}${b.account ? ` (${b.account})` : ""}`).join(", ")}.`;
}

/** The setup fields a sign-in takes, or not_supported for a brand added camera by camera. */
function accountFields(backend: Backend): Extract<SetupSpec, { kind: "account" }> {
  if (backend.setup.kind !== "account") throw new CommandError("not_supported", `${backend.label} has no account to sign in to.`, { brand: backend.brand });
  return backend.setup;
}

/**
 * The brand's fields from the params, checked against its SetupSpec: every
 * field present and not blank, nothing else. Messages name the field's
 * label, never its value. Secret values are kept exactly as typed.
 */
export function setupFields(backend: Backend, params: Record<string, unknown>): Record<string, string> {
  const spec = accountFields(backend);
  const known = new Set(spec.fields.map((f) => f.name));
  const extra = Object.keys(params).filter((k) => !known.has(k));
  if (extra.length) throw new CommandError("bad_params", `${backend.label} sign-in does not take ${extra.join(", ")}.`, { issues: extra.map((k) => ({ path: `fields.${k}`, message: "Unknown field" })) });
  const out: Record<string, string> = {};
  const missing: { path: string; message: string }[] = [];
  for (const f of spec.fields) {
    const v = params[f.name];
    if (typeof v !== "string" || v.trim() === "") missing.push({ path: `fields.${f.name}`, message: `${f.label} is required` });
    else out[f.name] = f.secret ? v : v.trim();
  }
  if (missing.length) throw new CommandError("bad_params", `${backend.label} sign-in needs ${missing.map((m) => m.message.replace(/ is required$/, "")).join(", ")}.`, { issues: missing });
  return out;
}

/** A safe copy of a sign-in failure: a message or detail that holds any secret value becomes a fixed message. */
function scrubbed(err: unknown, backend: Backend, secrets: string[]): unknown {
  if (!(err instanceof BackendError || err instanceof CommandError)) return err;
  const text = `${err.message} ${JSON.stringify(err.detail ?? {})}`;
  // Detail is searched as JSON, so look for each secret as typed and as JSON escapes it.
  if (!secrets.some((s) => s.length > 0 && (text.includes(s) || text.includes(JSON.stringify(s).slice(1, -1))))) return err;
  return new BackendError(err.code === "bad_params" ? "bad_params" : "brand_error", `${backend.label} did not accept the sign-in.`, { brand: backend.brand });
}

/** Runs a backend call with the given secret values scrubbed from any failure. */
async function guarded<T>(backend: Backend, secrets: string[], call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw scrubbed(err, backend, secrets);
  }
}

/** Tells the window the brand's session changed, and answers its status. */
async function sessionChanged(ctx: CommandContext, backend: Backend): Promise<BrandStatus> {
  const status = await backend.status();
  ctx.emit({ type: "session.changed", brand: backend.brand, state: status.signedIn ? "signed_in" : "signed_out", storage: status.storage });
  return status;
}

const brandParam = z.string().trim().min(1).describe("The brand id, as auth.status lists it.");

export const commands: AnyCommand[] = [
  defineCommand({
    id: "auth.status",
    label: "Sign-in status",
    description: "Per brand: signed in or not, the account, the last 4 characters of the key id, since when, and where the session is kept.",
    icon: "key-round",
    params: z.object({}),
    effect: "query",
    scope: "account",
    surfaces: ["ui", "cli"],
    poll: POLL.account,
    run: async (ctx): Promise<AuthStatus> => {
      const brands = await Promise.all(ctx.backends.map((b) => b.status()));
      const labels = new Map(ctx.backends.map((b) => [b.brand, b.label]));
      return { demo: ctx.host.demo, signedIn: brands.some((b) => b.signedIn), brands, message: summary(ctx.host.demo, brands, labels) };
    },
  }),
  defineCommand({
    id: "auth.login.start",
    label: "Sign in",
    description:
      "Signs in to a brand with the fields its setup asks for, in fields (Wyze: email, password, keyId, apiKey). Answers state needs_verification when the brand wants a code; finish with auth.login.verify.",
    icon: "log-in",
    // The brand's own string fields, checked against its SetupSpec in run.
    params: z.object({
      brand: brandParam,
      fields: z.record(z.string(), z.string()).describe("The brand's sign-in fields by name, from its setup (Wyze: email, password, keyId, apiKey)."),
    }),
    effect: "write",
    scope: "account",
    surfaces: ["ui", "cli"],
    invalidates: [...ALL_TOPICS],
    run: async (ctx, params): Promise<LoginOutcome> => {
      const backend = ctx.backend(params.brand);
      const fields = setupFields(backend, params.fields);
      const secrets = accountFields(backend).fields.filter((f) => f.secret).map((f) => fields[f.name] ?? "");
      const res = await guarded(backend, secrets, () => backend.login(fields));
      if (res.state === "needs_verification") return { brand: backend.brand, state: "needs_verification", hint: res.hint, offered: res.offered ?? [] };
      return { brand: backend.brand, state: "signed_in", account: (await sessionChanged(ctx, backend)).account };
    },
  }),
  defineCommand({
    id: "auth.login.verify",
    label: "Enter sign-in code",
    description: "Finishes a sign-in that answered needs_verification, with the code the brand sent or the authenticator app shows.",
    icon: "shield-check",
    params: z.object({ brand: brandParam, code: z.string().trim().min(1).max(16).describe("The verification code.") }),
    effect: "write",
    scope: "account",
    surfaces: ["ui", "cli"],
    invalidates: [...ALL_TOPICS],
    run: async (ctx, params): Promise<LoginOutcome> => {
      const backend = ctx.backend(params.brand);
      const spec = accountFields(backend);
      if (!spec.secondFactor || typeof backend.verify !== "function") {
        throw new CommandError("not_supported", `${backend.label} sign-in never asks for a code.`, { brand: backend.brand });
      }
      if (!(await backend.status()).pending) throw new CommandError("bad_params", `No ${backend.label} sign-in is waiting for a code. Start with auth.login.start.`);
      await guarded(backend, [params.code], () => (backend.verify as (code: string) => Promise<void>)(params.code));
      return { brand: backend.brand, state: "signed_in", account: (await sessionChanged(ctx, backend)).account };
    },
  }),
  defineCommand({
    id: "auth.logout",
    label: "Sign out",
    description: "Signs out of a brand and forgets its tokens and camera keys on this computer.",
    icon: "log-out",
    params: z.object({ brand: brandParam }),
    effect: "write",
    scope: "account",
    surfaces: ["ui", "cli"],
    invalidates: [...ALL_TOPICS],
    run: async (ctx, params): Promise<BrandStatus> => {
      const backend = ctx.backend(params.brand);
      await backend.logout();
      return sessionChanged(ctx, backend);
    },
  }),
];
