/**
 * Collects every CommandSpec, adds the shared `confirm` param and builds the
 * JSON Schema surfaces show (the CLI's `commands`, MCP tool input schemas,
 * the palette's params form). Fails at startup on a duplicate id or a spec
 * with problems (`specProblems`).
 */

import { z } from "zod";
import * as areas from "./commands";
import type { Capability, Effect } from "./model";
import { type AnyCommand, confirmParam, confirmWhenParam, needsConfirm, type Scope, SURFACES, type Surface, specProblems } from "./spec";

export type JsonSchema = Record<string, unknown>;

/** What `engine.commands()`, `cam-ui commands` and the MCP tool list show. */
export type CommandInfo = {
  id: string;
  label: string;
  description: string | null;
  icon: string | null;
  effect: Effect;
  scope: Scope;
  surfaces: Surface[];
  /** The camera capability it needs; null when every camera can or it is not camera-scoped. */
  needs: Capability | null;
  sensitive: "secret" | "image" | null;
  /** "full": the CLI and MCP need Full access whatever the effect. */
  access: "full" | null;
  poll: number | null;
  /** A `write` that asks for confirm only when a run would reduce monitoring (spec `confirmWhen`). */
  confirmsWhen: boolean;
  /** JSON Schema of the params, including confirm. */
  params: JsonSchema;
};

export type RegisteredCommand = {
  spec: AnyCommand;
  scope: Scope;
  surfaces: Surface[];
  /** The spec's params plus confirm, strict (unknown keys fail). */
  schema: z.ZodObject;
  info: CommandInfo;
};

export interface Registry {
  get(id: string): RegisteredCommand | undefined;
  list(): RegisteredCommand[];
  /** Every command, or those offered on one surface. */
  describe(surface?: Surface): CommandInfo[];
}

/** Every spec from src/core/commands, in area order. */
export function allCommands(): AnyCommand[] {
  return Object.values(areas as Record<string, AnyCommand[]>).flat();
}

function register(spec: AnyCommand): RegisteredCommand {
  const problems = specProblems(spec);
  if (problems.length) throw new Error(problems.join("; "));
  const scope: Scope = spec.scope ?? "camera";
  const surfaces = spec.surfaces ? SURFACES.filter((s) => spec.surfaces?.includes(s)) : [...SURFACES];
  const extra: Record<string, z.ZodType> = {};
  if (needsConfirm(spec.effect)) extra.confirm = confirmParam;
  else if (spec.confirmWhen) extra.confirm = confirmWhenParam;
  const schema = spec.params.extend(extra).strict();
  const info: CommandInfo = {
    id: spec.id,
    label: spec.label,
    description: spec.description ?? null,
    icon: spec.icon ?? null,
    effect: spec.effect,
    scope,
    surfaces,
    needs: spec.needs ?? null,
    sensitive: spec.sensitive ?? null,
    access: spec.access ?? null,
    poll: spec.poll ?? null,
    confirmsWhen: spec.confirmWhen !== undefined,
    params: z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema,
  };
  return { spec, scope, surfaces, schema, info };
}

/** Builds a registry. `demoOnly` specs are left out unless `demo` is true. */
export function createRegistry(specs: AnyCommand[] = allCommands(), opts: { demo?: boolean } = {}): Registry {
  const byId = new Map<string, RegisteredCommand>();
  for (const spec of specs) {
    if (spec.demoOnly && !opts.demo) continue;
    if (byId.has(spec.id)) throw new Error(`Duplicate command id "${spec.id}"`);
    byId.set(spec.id, register(spec));
  }
  const list = [...byId.values()];
  return {
    get: (id) => byId.get(id),
    list: () => list,
    describe: (surface) => (surface ? list.filter((c) => c.surfaces.includes(surface)) : list).map((c) => c.info),
  };
}
