/**
 * The command palette's pure logic (docs/ux/pages/command-palette.md), ported
 * from Mesh UI: the result items, matching and ranking, scope counts, `>` id
 * mode, params fields and defaults read from a command's JSON Schema, the
 * CLI and MCP text shown in the preview, and how a command runs (confirm
 * first for disruptive and destructive ones). No React and no `window.cam`,
 * so it is unit tested in Node (search.test.ts).
 *
 * Everything about a command comes from the registry (`CommandInfo`); this
 * file only decides how to find and describe it. Cameras are asked what they
 * can do (`capabilities` against a command's `needs`), never which brand
 * they are.
 */
import { z } from "zod";

import { allows } from "../../../../core/access";
import type { ExecuteResult } from "../../../../core/errors";
import type { AccessLevel, CameraView, Effect } from "../../../../core/model";
import type { CommandInfo, JsonSchema } from "../../../../core/registry";
import { needsConfirm } from "../../../../core/spec";

// ---------------------------------------------------------------------------
// Items

export type CommandItem = {
  kind: "command";
  key: string;
  info: CommandInfo;
  /** The registry label, or "<label>: <camera>" for a command offered on one camera. */
  label: string;
  /** Preset params (`{"camera":"Front door"}`); `{}` for the plain command. */
  params: Record<string, unknown>;
  /** Why it cannot run here ("No camera can do this"), or null. */
  unavailable: string | null;
  /** Whether the command line's and MCP's access levels allow it: the preview shows only those calls. */
  cli: boolean;
  mcp: boolean;
  /** A window-only command (no CLI or MCP surface): it runs here, with no CLI line or MCP tool. */
  windowOnly: boolean;
};

/** A place: a view, or a Settings section or row (Places). `anchor` is its `data-place` (lib/places.ts). */
export type PageItem = {
  kind: "page";
  key: string;
  label: string;
  path: string;
  routeId: string;
  anchor?: string;
  /** The view it is on ("Settings"). */
  context?: string;
  /** Other words a view is found by (RouteDef.keywords), ranked as a context match. */
  keywords?: string;
  place?: "page" | "section" | "setting";
};

export type CameraItem = {
  kind: "camera";
  key: string;
  id: string;
  /** The local name, else the brand's ("Front door"). */
  label: string;
  camera: CameraView;
  /** The model ("Video Doorbell v2"), and the group when it has one. */
  context: string;
};

export type Item = CommandItem | CameraItem | PageItem;
export type Kind = Item["kind"];
export type Scope = "all" | Kind;

/** The Search in dropdown's order (command-palette.md): Commands, Cameras, Places. */
export const KINDS: ReadonlyArray<Kind> = ["command", "camera", "page"];

/** Group order in the result list: cameras first, as the mockup (06-command-palette). */
export const GROUP_ORDER: ReadonlyArray<Kind> = ["camera", "command", "page"];

/** Commands that need a person and a window (sign-in steps) or a player (`stream.connect`) or the media handler (`event.media`), so the palette does not offer them. */
const HIDDEN = new Set<string>(["auth.login.start", "auth.login.verify", "event.media", "stream.connect", "stream.talk.start", "stream.talk.stop"]);

/** The two access levels and the switches the palette follows (docs/architecture/security.md#access-levels). */
export type Access = { cli: AccessLevel; mcp: AccessLevel; secrets: boolean; images: boolean };

export type AvailabilityContext = {
  /** False before any camera account (or the demo) is signed in: camera and account commands are not listed. */
  signedIn: boolean;
  /** The command line and MCP access levels (Settings); missing means both full. */
  access?: Access;
  /** The account's cameras, for `needs`; missing while they load. */
  cameras?: ReadonlyArray<CameraView> | null;
};

/** Whether each surface offers and allows a command: the preview shows only those calls. */
export function surfacesFor(info: Pick<CommandInfo, "effect" | "sensitive" | "access" | "surfaces">, access: Access | undefined): { cli: boolean; mcp: boolean } {
  const on = (s: "cli" | "mcp", level: AccessLevel | undefined) =>
    info.surfaces.includes(s) && (level === undefined || allows({ level, secrets: access?.secrets ?? false, images: access?.images ?? false }, info));
  return { cli: on("cli", access?.cli), mcp: on("mcp", access?.mcp) };
}

/** Why the palette cannot run a command the command line's level does not allow; it runs as the CLI would. */
export function cliRefusal(access: Access | undefined): string {
  return access?.cli === "off" ? "The command line is off in Settings" : "The command line's access in Settings does not allow this";
}

/** Cameras that can run a command: every camera when it needs nothing. */
export function camerasFor(info: Pick<CommandInfo, "needs">, cameras: ReadonlyArray<CameraView>): CameraView[] {
  const need = info.needs;
  return need ? cameras.filter((c) => c.capabilities.includes(need)) : [...cameras];
}

/**
 * Whether the palette lists a command (`false`), and if so why it cannot run
 * (`string`) or that it can (`null`). Signed out, only app and auth commands
 * are listed. A command no camera can run (its `needs`) is dimmed; the
 * engine still has the last word (`not_supported`).
 */
export function availability(info: CommandInfo, ctx: AvailabilityContext): string | null | false {
  if (HIDDEN.has(info.id) || !info.surfaces.includes("ui")) return false;
  if (!ctx.signedIn && (info.scope === "camera" || info.scope === "account")) return false;
  const windowOnly = !info.surfaces.includes("cli") && !info.surfaces.includes("mcp");
  // Below both levels: neither the CLI nor an agent could run it, so the palette does not list it.
  const surfaces = surfacesFor(info, ctx.access);
  if (!windowOnly && !surfaces.cli && !surfaces.mcp) return false;
  if (info.needs && ctx.cameras && camerasFor(info, ctx.cameras).length === 0) return "No camera can do this";
  return null;
}

export function commandItems(commands: ReadonlyArray<CommandInfo>, ctx: AvailabilityContext): CommandItem[] {
  const out: CommandItem[] = [];
  for (const info of commands) {
    const unavailable = availability(info, ctx);
    if (unavailable === false) continue;
    const windowOnly = !info.surfaces.includes("cli") && !info.surfaces.includes("mcp");
    out.push({ kind: "command", key: `command:${info.id}`, info, label: info.label, params: {}, unavailable, ...surfacesFor(info, ctx.access), windowOnly });
  }
  return out;
}

/** The views Places lists: every route without an id in its path, the dev gallery aside. */
export function pageItems(routes: ReadonlyArray<{ id: string; path: string; title: string; keywords?: string }>): PageItem[] {
  // The Camera view needs an id; the palette reaches it through camera rows.
  const seen = new Set<string>();
  return routes
    .filter((r) => !r.path.includes(":") && !r.path.startsWith("/dev/") && !seen.has(r.id) && seen.add(r.id))
    .map((r) => ({ kind: "page", key: `page:${r.id}`, label: r.title, path: r.path, routeId: r.id, keywords: r.keywords, place: "page" }));
}

export type PlaceEntry = { route: string; title: string; kind: "section" | "setting"; anchor: string; when: string | null };

/**
 * The sections and rows Places offers: each on its view (`context`), with the
 * anchor it jumps to. `shown` leaves out the ones the view would not show now
 * (their show-if rule, features/palette/placeRules.ts).
 */
export function placeItems(
  places: ReadonlyArray<PlaceEntry>,
  routes: ReadonlyArray<{ id: string; path: string; title: string }>,
  shown: (rule: string | null) => boolean,
): PageItem[] {
  const pageOf = new Map<string, { id: string; path: string; title: string }>();
  for (const r of routes) if (!r.path.includes(":") && !pageOf.has(r.id)) pageOf.set(r.id, r);
  const out: PageItem[] = [];
  for (const p of places) {
    const page = pageOf.get(p.route);
    if (!page || !shown(p.when)) continue;
    out.push({ kind: "page", key: `place:${p.route}:${p.anchor}`, label: p.title, path: page.path, routeId: page.id, anchor: p.anchor, context: page.title, place: p.kind });
  }
  return out;
}

export function cameraItems(cameras: ReadonlyArray<CameraView> | null): CameraItem[] {
  return (cameras ?? []).map((c) => ({
    kind: "camera",
    key: `camera:${c.id}`,
    id: c.id,
    label: c.displayName,
    camera: c,
    context: [c.modelName, c.group].filter(Boolean).join(" · "),
  }));
}

// ---------------------------------------------------------------------------
// Matching

/** Half-open [start, end) character ranges to highlight. */
export type Range = readonly [number, number];
export type Match = { score: number; ranges: Range[] };

const isWordStart = (text: string, i: number) => i === 0 || !/[a-z0-9]/i.test(text[i - 1] ?? "");

/** One query token against one text. Exact beats prefix beats word start beats substring beats fuzzy. */
function matchToken(token: string, text: string, fuzzy: boolean): Match | null {
  const t = text.toLowerCase();
  if (t === token) return { score: 1000, ranges: [[0, token.length]] };
  if (t.startsWith(token)) return { score: 800 - Math.min(t.length - token.length, 100), ranges: [[0, token.length]] };
  let at = t.indexOf(token);
  let firstAt = at;
  while (at > 0 && !isWordStart(t, at)) at = t.indexOf(token, at + 1);
  if (at > 0) return { score: 600 - Math.min(at, 100), ranges: [[at, at + token.length]] };
  if (firstAt >= 0) return { score: 400 - Math.min(firstAt, 100), ranges: [[firstAt, firstAt + token.length]] };
  // Fuzzy: every character in order. Only for tokens of 2+ characters, so one letter does not match everything.
  if (!fuzzy || token.length < 2) return null;
  const ranges: [number, number][] = [];
  let from = 0;
  let gaps = 0;
  for (const ch of token) {
    const i = t.indexOf(ch, from);
    if (i < 0) return null;
    gaps += i - from;
    const last = ranges[ranges.length - 1];
    if (last && last[1] === i) last[1] = i + 1;
    else ranges.push([i, i + 1]);
    from = i + 1;
  }
  firstAt = ranges[0]?.[0] ?? 0;
  if (gaps > token.length * 3) return null;
  return { score: 200 - Math.min(gaps * 5 + firstAt, 190), ranges };
}

/**
 * Every whitespace-separated token must match; scores add up. Null when one
 * does not. `fuzzy: false` (id mode) needs each token as a substring.
 */
export function matchText(query: string, text: string, { fuzzy = true } = {}): Match | null {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { score: 0, ranges: [] };
  let score = 0;
  const ranges: Range[] = [];
  for (const token of tokens) {
    const m = matchToken(token, text, fuzzy);
    if (!m) return null;
    score += m.score;
    ranges.push(...m.ranges);
  }
  return { score, ranges: mergeRanges(ranges) };
}

function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** Splits text into plain and highlighted parts for rendering. */
export function highlightParts(text: string, ranges: ReadonlyArray<Range>): { text: string; hit: boolean }[] {
  const parts: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s > at) parts.push({ text: text.slice(at, s), hit: false });
    parts.push({ text: text.slice(s, e), hit: true });
    at = e;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}

// ---------------------------------------------------------------------------
// Search

export type Hit = {
  item: Item;
  score: number;
  /** Highlight in the label. */
  ranges: Range[];
  /** Highlight in the command id (`>` mode). */
  idRanges: Range[];
};

export type Sources = {
  commands: ReadonlyArray<CommandItem>;
  cameras: ReadonlyArray<CameraItem>;
  pages: ReadonlyArray<PageItem>;
  /** Keys of recently run commands, newest first; shown on an empty query. */
  recent?: ReadonlyArray<string>;
};

export type SearchResult = {
  /** `id` when the query starts with `>`: commands only, matched by id and label. */
  mode: "text" | "id";
  groups: { kind: Kind; hits: Hit[] }[];
  /** Matches per kind, before the scope and group limits. */
  counts: Record<Kind, number>;
  /** Matches in the current scope. */
  total: number;
  /** The selectable hits in display order. */
  flat: Hit[];
};

/** Most rows a group shows under "All"; its own scope shows every match. */
export const GROUP_LIMIT: Record<Kind, number> = { command: 50, camera: 5, page: 8 };

/** How many matched cameras offer their camera commands ("Camera details: Front door"). */
const CAMERA_COMMANDS_FOR = 2;

/** The effects a query can name to list every command of that kind ("disruptive"). */
const EFFECTS: ReadonlyArray<Effect> = ["query", "write", "disruptive", "destructive"];

function rank(hits: Hit[]): Hit[] {
  return hits.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
}

/** The camera param a command takes, when it can act on one camera (required, or optional as stream.status). */
function cameraField(info: CommandInfo): ParamField | undefined {
  return paramFields(info.params).find((f) => f.kind === "ref" && f.refKind === "camera");
}

/**
 * A matched camera's own commands: every listed command that acts on one
 * camera and that this camera can run, with the camera filled in, so typing
 * a camera's name offers what can be done to it (06-command-palette).
 */
export function cameraCommands(camera: CameraItem, commands: ReadonlyArray<CommandItem>): CommandItem[] {
  const out: CommandItem[] = [];
  for (const c of commands) {
    if (Object.keys(c.params).length > 0 || c.unavailable !== null) continue;
    const field = cameraField(c.info);
    if (!field || (c.info.needs && !camera.camera.capabilities.includes(c.info.needs))) continue;
    const params = { [field.name]: camera.label };
    out.push({ ...c, key: `command:${c.info.id} ${JSON.stringify(params)}`, label: `${c.info.label}: ${camera.label}`, params });
  }
  return out;
}

export function search(query: string, sources: Sources, requested: Scope = "all"): SearchResult {
  const trimmed = query.trim();
  const mode = trimmed.startsWith(">") ? "id" : "text";
  // `>` lists only commands, so a camera or place scope falls back to All.
  const scope: Scope = mode === "id" && requested !== "command" ? "all" : requested;
  const q = mode === "id" ? trimmed.slice(1).trim() : trimmed;
  const effectQuery = mode === "text" && EFFECTS.some((e) => e === q.toLowerCase());
  const byKind: Record<Kind, Hit[]> = { command: [], camera: [], page: [] };

  if (mode === "id") {
    for (const item of sources.commands) {
      if (Object.keys(item.params).length > 0) continue; // camera presets are shortcuts, not ids
      const id = matchText(q, item.info.id, { fuzzy: false });
      const label = matchText(q, item.label, { fuzzy: false });
      if (!id && !label) continue;
      // Ids rank ahead of labels in id mode.
      const score = Math.max(id ? id.score + 50 : 0, label?.score ?? 0);
      byKind.command.push({ item, score, ranges: label?.ranges ?? [], idRanges: id?.ranges ?? [] });
    }
    rank(byKind.command);
  } else if (q === "") {
    const recent = sources.recent ?? [];
    const order = (key: string) => {
      const i = recent.indexOf(key);
      return i < 0 ? 0 : 1000 - i;
    };
    byKind.command = sources.commands.map((item) => ({ item, score: order(item.key), ranges: [], idRanges: [] }));
    byKind.command.sort((a, b) => b.score - a.score);
    // With nothing typed, Places lists the views only, not every section and row.
    byKind.page = sources.pages.filter((item) => !item.anchor).map((item) => ({ item, score: 0, ranges: [], idRanges: [] }));
  } else {
    const add = (kind: Kind, items: ReadonlyArray<Item>, extra?: (item: Item) => string | null) => {
      for (const item of items) {
        const m = matchText(q, item.label);
        const alt = extra?.(item);
        const m2 = !m && alt ? matchText(q, alt) : null;
        if (m) byKind[kind].push({ item, score: m.score, ranges: m.ranges, idRanges: [] });
        // A match only in the context ranks below every label match.
        else if (m2) byKind[kind].push({ item, score: m2.score / 10, ranges: [], idRanges: [] });
      }
      rank(byKind[kind]);
    };
    // An effect's name ("write", "destructive") lists every command with that effect, by label, with no
    // group limit, so the whole category can be read at once.
    const effect = EFFECTS.find((e) => e === q.toLowerCase());
    if (effectQuery && effect) {
      byKind.command = sources.commands
        .filter((item) => item.info.effect === effect && Object.keys(item.params).length === 0)
        .map((item) => ({ item, score: 0, ranges: [], idRanges: [] }));
      rank(byKind.command);
    } else add("command", sources.commands);
    // A camera matches its name, then (ranked lower) its model and group.
    add("camera", sources.cameras, (i) => (i.kind === "camera" ? i.context : null));
    // A place matches its title, then (ranked lower) the view it is on or its keywords.
    add("page", sources.pages, (i) => (i.kind === "page" ? (i.context ?? i.keywords ?? null) : null));
    // The best matched cameras by name offer their commands, below every command matched by its own label.
    if (!effectQuery) {
      const named = byKind.camera.filter((h) => h.ranges.length > 0).slice(0, CAMERA_COMMANDS_FOR);
      const have = new Set(byKind.command.map((h) => h.item.key));
      named.forEach((cam, i) => {
        const camera = cam.item as CameraItem;
        for (const item of cameraCommands(camera, sources.commands)) {
          if (have.has(item.key)) continue;
          const at = item.label.length - camera.label.length;
          byKind.command.push({ item, score: cam.score / 20 - i, ranges: cam.ranges.map(([s, e]) => [s + at, e + at] as const), idRanges: [] });
        }
      });
      rank(byKind.command);
    }
  }

  const kinds = mode === "id" ? (["command"] as Kind[]) : GROUP_ORDER;
  const counts: Record<Kind, number> = {
    command: byKind.command.length,
    camera: mode === "id" ? 0 : byKind.camera.length,
    page: mode === "id" ? 0 : byKind.page.length,
  };
  const groups = kinds
    .filter((k) => scope === "all" || scope === k)
    .map((kind) => ({ kind, hits: scope === "all" && !(kind === "command" && effectQuery) ? byKind[kind].slice(0, GROUP_LIMIT[kind]) : byKind[kind] }))
    .filter((g) => g.hits.length > 0);
  const total = scope === "all" ? KINDS.reduce((sum, k) => sum + counts[k], 0) : counts[scope];
  return { mode, groups, counts, total, flat: groups.flatMap((g) => g.hits) };
}

// ---------------------------------------------------------------------------
// Params from JSON Schema

/** The registry adds `confirm`; the palette sends it only after the person confirms. */
const SHARED_PARAMS = new Set(["confirm"]);

export type RefKind = "camera" | "event";

export type ParamField = {
  name: string;
  required: boolean;
  description: string | null;
  /** `ref`: an entity picker; `enum`: a dropdown. */
  kind: "ref" | "enum" | "boolean" | "integer" | "number" | "string" | "list";
  /** Accepts null. */
  nullable: boolean;
  refKind: RefKind | null;
  options: string[];
  /** Small enums (up to 4 short options). */
  segmented: boolean;
  default: unknown;
  min: number | null;
  max: number | null;
};

type Prop = JsonSchema & {
  type?: string;
  enum?: unknown[];
  anyOf?: Prop[];
  items?: Prop;
  description?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
};

/** `ref("camera")` describes itself as "A camera id or exact name (case-insensitive)." (src/core/spec.ts). */
const REF_RE = /\b(?:an?|this)\s+(camera|event)\b[^.;]*\bid\b/i;

function refKindOf(...descriptions: (string | undefined)[]): RefKind | null {
  for (const d of descriptions) {
    const m = d ? REF_RE.exec(d) : null;
    if (m?.[1]) return m[1].toLowerCase() as RefKind;
  }
  return null;
}

/** The fields the params form shows: the camera picker first, then the rest in schema order. */
export function paramFields(schema: JsonSchema): ParamField[] {
  const props = (schema.properties ?? {}) as Record<string, Prop>;
  const required = new Set((schema.required as string[] | undefined) ?? []);
  const fields = Object.entries(props)
    .filter(([name]) => !SHARED_PARAMS.has(name))
    .map(([name, prop]): ParamField => {
      const branches = prop.anyOf ?? [prop];
      const nullable = branches.some((b) => b.type === "null");
      const main = branches.find((b) => b.type !== "null") ?? prop;
      const options = (main.enum ?? []).map(String);
      const refKind = main.type === "string" && options.length === 0 ? refKindOf(prop.description, main.description) : null;
      const kind: ParamField["kind"] = refKind
        ? "ref"
        : options.length > 0
          ? "enum"
          : main.type === "array"
            ? "list"
            : main.type === "boolean" || main.type === "integer" || main.type === "number"
              ? main.type
              : "string";
      if (kind === "list") options.push(...(main.items?.enum ?? []).map(String));
      return {
        name,
        required: required.has(name),
        description: prop.description ?? main.description ?? null,
        kind,
        nullable,
        refKind,
        options,
        segmented: kind === "enum" && options.length <= 4 && options.every((o) => o.length <= 10),
        default: prop.default ?? main.default,
        min: main.minimum ?? null,
        max: main.maximum ?? null,
      };
    });
  const isCamera = (f: ParamField) => (f.refKind === "camera" ? 0 : 1);
  return fields.sort((a, b) => isCamera(a) - isCamera(b));
}

/** The params a form starts with: schema defaults, then the preset's params on top. */
export function defaultParams(schema: JsonSchema, preset: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of paramFields(schema)) if (f.default !== undefined) out[f.name] = f.default;
  return { ...out, ...preset };
}

/**
 * Params with the schema defaults left out, so the CLI and MCP lines show
 * only what the user chose.
 */
export function chosenParams(schema: JsonSchema, params: Record<string, unknown>): Record<string, unknown> {
  const defaults = new Map(paramFields(schema).map((f) => [f.name, f.default]));
  return Object.fromEntries(
    Object.entries(params).filter(([k, v]) => v !== undefined && JSON.stringify(v) !== JSON.stringify(defaults.get(k))),
  );
}

// The renderer's CSP has no 'unsafe-eval', so zod must not compile parsers with new Function.
z.config({ jitless: true });

const validators = new WeakMap<JsonSchema, z.ZodType | null>();

/**
 * Field messages for invalid params, from zod (the same messages the engine
 * returns in `bad_params`), keyed by top-level field. Empty when valid.
 */
export function validateParams(schema: JsonSchema, params: Record<string, unknown>): Record<string, string> {
  let v = validators.get(schema);
  if (v === undefined) {
    try {
      v = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
    } catch {
      v = null;
    }
    validators.set(schema, v);
  }
  if (!v) return {};
  const res = v.safeParse(params);
  if (res.success) return {};
  const out: Record<string, string> = {};
  for (const issue of res.error.issues) {
    const key = issue.path.length ? String(issue.path[0]) : "";
    out[key] ??= issue.message;
  }
  return out;
}

/** Required fields with no value yet. The form marks them instead of showing a zod message. */
export function missingRequired(schema: JsonSchema, params: Record<string, unknown>): string[] {
  return paramFields(schema)
    .filter((f) => f.required && params[f.name] === undefined)
    .map((f) => f.name);
}

// ---------------------------------------------------------------------------
// Running

/** What the nested confirm shows (components/ui/confirm.tsx `ConfirmAsk`). */
export type RunAsk = {
  effect: Effect;
  title: string;
  message: string;
  confirmLabel: string;
  typeToConfirm?: string;
  /** A `write` the engine asked about (`confirmWhen`): reads as disruptive. */
  offline?: boolean;
};

export type RunRequest = {
  id: string;
  effect: Effect;
  params: Record<string, unknown>;
  /** Omit for one-shot actions to show the engine's request acknowledgement. */
  success?: string;
  /** Shown while a disruptive command runs. */
  progress?: string;
  failure: string;
  confirm: Omit<RunAsk, "effect" | "message">;
};

/** The first entity picker's value ("Front door"), which names what a command changes. */
function targetName(fields: ReadonlyArray<ParamField>, params: Record<string, unknown>): string | null {
  for (const f of fields) {
    const v = params[f.name];
    if (f.kind === "ref" && typeof v === "string" && v !== "") return v;
  }
  return null;
}

/** The label without a trailing ellipsis or the camera it was offered on. */
const bare = (label: string) => label.replace(/…$|\.\.\.$/, "");

// These commands acknowledge dispatch. Settings with verified readback keep their normal toast.
const requestOnly = new Set([
  "camera.on", "camera.off", "camera.restart", "camera.siren.start", "camera.siren.stop",
  "camera.ptz.move", "camera.ptz.goto", "camera.ptz.home", "camera.ptz.reset",
]);

/**
 * How the palette runs any command, from the registry entry alone: success
 * toast, progress toast for disruptive ones, and a confirm titled with the
 * target. Destructive commands with a target ask for its name to be typed.
 * The consequence text is the engine's `needs_confirm` message.
 */
export function runRequest(info: CommandInfo, params: Record<string, unknown>, fields: ReadonlyArray<ParamField> = paramFields(info.params)): RunRequest {
  const target = targetName(fields, params);
  const label = bare(info.label);
  const action = requestOnly.has(info.id);
  const progress = action ? (target ? `Sending request for ${target}` : "Sending request") : (target ? `${label}: ${target}` : label);
  return {
    id: info.id,
    effect: info.effect,
    params,
    success: action ? undefined : target ? `Done: ${label}, ${target}` : `Done: ${label}`,
    progress: info.effect === "disruptive" ? progress : undefined,
    failure: `Couldn't run ${label}`,
    confirm: {
      title: target ? `${label}: ${target}?` : `${label}?`,
      confirmLabel: label,
      typeToConfirm: info.effect === "destructive" && target ? target : undefined,
    },
  };
}

function successTitle(req: RunRequest, result: unknown): string {
  if (req.success) return req.success;
  if (result && typeof result === "object" && "message" in result && typeof result.message === "string") {
    return result.message.replace(/\.$/, "");
  }
  return "Request sent";
}

export type Notify = {
  success(title: string, rest?: { detail?: string }): number;
  progress(title: string, rest?: { detail?: string }): number;
  error(title: string, rest?: { detail?: string }): number;
  update(id: number, kind: "success" | "error", input: { title: string; detail?: string }): number;
};

export type RunDeps = {
  execute(id: string, params: Record<string, unknown>): Promise<ExecuteResult>;
  /** Shows the nested confirm; resolves true when the person confirms. */
  ask(ask: RunAsk): Promise<boolean>;
  notify: Notify;
};

/**
 * Runs a command as every surface does (docs/ux/overview.md#confirmations).
 * A query runs and returns its envelope, with no toast. Anything else runs
 * once without `confirm`: when the engine answers `needs_confirm`
 * (disruptive and destructive, or a `confirmWhen` write that would stop a
 * camera watching), its message is the confirm's text, and only after the
 * person confirms does it run again with `confirm: true`. Null when they
 * cancel. Changes toast their outcome.
 */
export async function performRun(req: RunRequest, deps: RunDeps): Promise<ExecuteResult | null> {
  if (req.effect === "query") return deps.execute(req.id, req.params);
  let res = await deps.execute(req.id, req.params);
  if (!res.ok && res.error.code === "needs_confirm") {
    const ok = await deps.ask({ ...req.confirm, effect: req.effect, message: res.error.message, offline: req.effect === "write" || undefined });
    if (!ok) return null;
    const progress = req.progress ? deps.notify.progress(req.progress) : null;
    res = await deps.execute(req.id, { ...req.params, confirm: true });
    const input = res.ok ? { title: successTitle(req, res.result) } : { title: req.failure, detail: res.error.message };
    if (progress !== null) deps.notify.update(progress, res.ok ? "success" : "error", input);
    else if (res.ok) deps.notify.success(input.title);
    else deps.notify.error(input.title, { detail: input.detail });
    return res;
  }
  if (res.ok) deps.notify.success(successTitle(req, res.result));
  else deps.notify.error(req.failure, { detail: res.error.message });
  return res;
}

// ---------------------------------------------------------------------------
// CLI and MCP text

export { needsConfirm };

/** The equivalent CLI line: `cam-ui run camera.get --params '{"camera":"Front door"}'`. */
export function cliLine(id: string, params: Record<string, unknown>, effect: Effect): string {
  const json = Object.keys(params).length ? ` --params '${JSON.stringify(params).replaceAll("'", "'\\''")}'` : "";
  return `cam-ui run ${id}${json}${needsConfirm(effect) ? " --confirm" : ""}`;
}

/** The MCP tool name for a command, as the MCP server names it (src/cli/mcp.ts `toolName`, checked by search.test.ts). */
export const toolName = (id: string): string => id.replaceAll(".", "_");

/** The MCP `tools/call` an agent would send for the same params. */
export function mcpCall(id: string, params: Record<string, unknown>, effect: Effect): { name: string; arguments: Record<string, unknown> } {
  return { name: toolName(id), arguments: needsConfirm(effect) ? { ...params, confirm: true } : params };
}
