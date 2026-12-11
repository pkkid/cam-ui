/**
 * Settings' pure logic, kept apart from the components so node tests can
 * import it (the components pull in the theme store, which needs a window):
 * section ids, the summary lines under each section title, the wall view
 * prefs parser, the wall order writes, the Edit groups plan and the
 * Camera accounts rows and sign-in steps.
 * Imports are relative (no `~`), as Mesh UI's tested renderer logic.
 */
import type { AuditList, AuditListEntry } from "../../../../core/audit";
import type { ExecuteError } from "../../../../core/errors";
import { nameList } from "../../../../core/format";
import type { AccessLevel, AccountSummary, AppInfo, AuthStatus, CameraView, Quality, SessionStorageKind, SetupView, VerificationMethod } from "../../../../core/model";
import { CLOUD_PATH, pathName } from "../wall/cameraState";

// ---------------------------------------------------------------------------
// Cameras: the Stream path choice

export type PathChoice = {
  /** Null is Auto (`stream.path.set` "auto"). */
  path: string | null;
  label: string;
  /** A muted line under the label. */
  note: string | null;
};

/**
 * The row menu's Stream path choices: Auto, then each path the camera offers
 * in people's words ("LAN", "Wyze cloud"), the cloud path noting that its
 * video goes through the internet. Null for a camera without `stream_path`
 * (the submenu is hidden).
 */
export function pathChoices(camera: Pick<CameraView, "capabilities" | "path">): PathChoice[] | null {
  if (!camera.capabilities.includes("stream_path")) return null;
  return [
    { path: null, label: "Auto", note: "The usual path for this model" },
    ...(camera.path.offered ?? []).map((p) => ({ path: p, label: pathName(p), note: p === CLOUD_PATH ? "Goes through the internet" : null })),
  ];
}

/** The submenu trigger's words: "Stream path: Auto", "Stream path: Wyze cloud". */
export const pathChoiceLabel = (override: string | null): string => `Stream path: ${override === null ? "Auto" : pathName(override)}`;

// ---------------------------------------------------------------------------
// Page

/** Deep-link names (`#/settings/<section>`), in page order. */
export const SETTINGS_SECTIONS = ["appearance", "wall", "cameras", "account", "agents", "shortcuts", "about"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const sectionId = (s: SettingsSection): string => `settings-${s}`;

/** The header's line: "alex@example.com · 7 cameras · Cam UI 0.1.0". */
export function headerLine(accounts: ReadonlyArray<AccountSummary>, version: string | null): string {
  const signedIn = accounts.filter((a) => a.signedIn);
  const who = signedIn.map((a) => a.email ?? a.name ?? a.label);
  const cameras = signedIn.reduce((n, a) => n + a.cameras, 0);
  return [who.length ? nameList(who) : "No camera account yet", signedIn.length ? `${cameras} ${cameras === 1 ? "camera" : "cameras"}` : null, version ? `Cam UI ${version}` : null]
    .filter(Boolean)
    .join(" · ");
}

/** Why a control that lands in a later milestone is disabled: its tooltip. */
export const LATER = (milestone: string, what: string): string => `${what} comes in ${milestone}`;

// ---------------------------------------------------------------------------
// Appearance

/** "Gruvbox Hard in dark, Classic in light · follows the system": what is picked. */
export function appearanceSummary(mode: "system" | "light" | "dark", light: string, dark: string): string {
  const themes = light === dark ? light : `${dark} in dark, ${light} in light`;
  return `${themes} · ${mode === "system" ? "follows the system" : `always ${mode}`}`;
}

// ---------------------------------------------------------------------------
// Wall view prefs (localStorage, view state)

/** The wall's layouts (docs/ux/pages/wall.md, Topbar), in the Layout dropdown's order. */
export const WALL_LAYOUTS = [
  { value: "auto", label: "Auto" },
  { value: "1x1", label: "1 x 1" },
  { value: "2x2", label: "2 x 2" },
  { value: "3x3", label: "3 x 3" },
  { value: "4x4", label: "4 x 4" },
  { value: "1+5", label: "1 + 5" },
  { value: "1+7", label: "1 + 7" },
] as const;

export type WallLayout = (typeof WALL_LAYOUTS)[number]["value"];

export type WallPrefs = {
  /** The layout a group starts with until one is picked on the wall. */
  layout: WallLayout;
  showNames: boolean;
  /** The "HD · LAN" stream badge on tile hover. */
  showBadge: boolean;
  /** Quality for tiles under about 480px wide. */
  smallQuality: Quality;
  /** Off: streams stop 30s after the window is hidden. */
  keepStreams: boolean;
};

export const DEFAULT_WALL_PREFS: WallPrefs = { layout: "auto", showNames: true, showBadge: true, smallQuality: "sd", keepStreams: false };

/** Wall prefs from stored JSON over the defaults; unknown keys and wrong types are dropped. */
export function parseWallPrefs(raw: string | null): WallPrefs {
  let value: unknown = null;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  const out = { ...DEFAULT_WALL_PREFS };
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const v = value as Record<string, unknown>;
  if (WALL_LAYOUTS.some((l) => l.value === v.layout)) out.layout = v.layout as WallLayout;
  if (typeof v.showNames === "boolean") out.showNames = v.showNames;
  if (typeof v.showBadge === "boolean") out.showBadge = v.showBadge;
  if (v.smallQuality === "sd" || v.smallQuality === "hd") out.smallQuality = v.smallQuality;
  if (typeof v.keepStreams === "boolean") out.keepStreams = v.keepStreams;
  return out;
}

/** "Auto layout, names shown, SD on small tiles". */
export function wallSummary(p: WallPrefs): string {
  const layout = WALL_LAYOUTS.find((l) => l.value === p.layout)?.label ?? "Auto";
  return `${layout} layout, names ${p.showNames ? "shown" : "hidden"}, ${p.smallQuality.toUpperCase()} on small tiles`;
}

// ---------------------------------------------------------------------------
// Cameras

/** Moves the item at `from` to `to`, shifting the rest. Out-of-range indexes return the list unchanged. */
export function moveItem<T>(list: ReadonlyArray<T>, from: number, to: number): T[] {
  const out = [...list];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out;
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item as T);
  return out;
}

/** The `app.cameras.set {order}` writes that make `ids` the wall order: each camera whose order is not its index. */
export function orderWrites(cameras: ReadonlyArray<Pick<CameraView, "id" | "order">>, ids: ReadonlyArray<string>): { camera: string; order: number }[] {
  const byId = new Map(cameras.map((c) => [c.id, c]));
  return ids.flatMap((id, order) => (byId.has(id) && byId.get(id)?.order !== order ? [{ camera: id, order }] : []));
}

/** "7 cameras, 1 hidden from the wall · 2 groups". */
export function camerasSummary(cameras: ReadonlyArray<Pick<CameraView, "hidden">>, groups: number): string {
  const hidden = cameras.filter((c) => c.hidden).length;
  const count = `${cameras.length} ${cameras.length === 1 ? "camera" : "cameras"}${hidden ? `, ${hidden} hidden from the wall` : ""}`;
  return `${count} · ${groups === 0 ? "no groups" : `${groups} ${groups === 1 ? "group" : "groups"}`}`;
}

// ---------------------------------------------------------------------------
// Edit groups

/** As app.ts: the longest group name and the most groups. */
export const GROUP_NAME_MAX = 64;
export const GROUPS_MAX = 20;

/** One group in the form: its name when the form opened (null for a new one) and now. */
export type GroupRow = { key: number; original: string | null; name: string };

/** What saving the form runs: the groups in order, then the cameras that follow a renamed group. */
export type GroupsPlan = { groups: string[]; moves: { camera: string; group: string }[] };

/** The first problem with the form, or null when it can be saved. */
export function groupsProblem(rows: ReadonlyArray<GroupRow>): string | null {
  if (rows.length > GROUPS_MAX) return `At most ${GROUPS_MAX} groups.`;
  const seen = new Set<string>();
  for (const row of rows) {
    const name = row.name.trim();
    if (!name) return "Every group needs a name.";
    if (name.length > GROUP_NAME_MAX) return `Group names are at most ${GROUP_NAME_MAX} characters.`;
    const key = name.toLowerCase();
    if (seen.has(key)) return `The group "${name}" is listed twice.`;
    seen.add(key);
  }
  return null;
}

/** The writes for a valid form. A rename that only changes case needs no moves: app.groups.set keeps those cameras. */
export function groupsPlan(rows: ReadonlyArray<GroupRow>, cameras: ReadonlyArray<Pick<CameraView, "id" | "group">>): GroupsPlan {
  const groups = rows.map((r) => r.name.trim());
  const moves: GroupsPlan["moves"] = [];
  for (const row of rows) {
    const name = row.name.trim();
    if (row.original === null || row.original.toLowerCase() === name.toLowerCase()) continue;
    for (const c of cameras) if (c.group === row.original) moves.push({ camera: c.id, group: name });
  }
  return { groups, moves };
}

// ---------------------------------------------------------------------------
// Command line and agents

/** The CLI line to try, and the command that adds the MCP server for each agent CLI (cli-and-mcp.md, Setup snippets). */
export const CLI_EXAMPLE = "cam-ui run camera.list";
export const MCP_ADD = [
  { agent: "Claude Code", text: "claude mcp add cam-ui -- cam-ui mcp" },
  { agent: "Codex", text: "codex mcp add cam-ui -- cam-ui mcp" },
] as const;
export const MCP_DEMO = "claude mcp add cam-ui-demo -- cam-ui mcp --demo";

/** The levels, least to most; the row's description says what the chosen one allows. */
export const ACCESS_OPTIONS: ReadonlyArray<{ value: AccessLevel; label: string }> = [
  { value: "off", label: "Off" },
  { value: "read", label: "Read only" },
  { value: "changes", label: "Changes" },
  { value: "full", label: "Full access" },
];

/** What each level allows, by effect (docs/architecture/security.md#access-levels). */
export const ACCESS_DETAIL: Record<AccessLevel, string> = {
  off: "Every command is refused.",
  read: "Can look at cameras and settings, but not change them.",
  changes: "Can look and make changes, such as night vision or restarting a camera, but never anything that cannot be undone.",
  full: "Can run every command, including ones that cannot be undone, such as formatting an SD card.",
};

/** "14 calls this week, 1 blocked": the section's summary from the audit list. */
export function auditSummary(audit: AuditList): string {
  const blocked = audit.entries.filter((e) => e.code === "access_denied").length;
  const calls = audit.weekTotal === 0 ? "No calls this week" : `${audit.weekTotal.toLocaleString("en-US")} ${audit.weekTotal === 1 ? "call" : "calls"} this week`;
  return blocked ? `${calls}, ${blocked} blocked` : calls;
}

/** The result word for an audit entry: ok, blocked (access), needs confirm, or its error code. */
export function auditResult(e: Pick<AuditListEntry, "ok" | "code">): { label: string; tone: "success" | "warning" | "destructive" } {
  if (e.ok) return { label: "ok", tone: "success" };
  if (e.code === "access_denied") return { label: "blocked", tone: "destructive" };
  if (e.code === "needs_confirm") return { label: "needs confirm", tone: "warning" };
  return { label: e.code ?? "failed", tone: "warning" };
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts and About

/** "6 rebindable, all at their defaults" or "6 rebindable, 2 changed". */
export function shortcutsSummary(total: number, changed: number): string {
  return `${total} rebindable, ${changed === 0 ? "all at their defaults" : `${changed} changed`}`;
}

const OS_NAME: Record<string, string> = { darwin: "macOS", win32: "Windows", linux: "Linux" };

/** "Electron 45.3.1 · Linux x64 · demo cameras". */
export function platformLine(info: AppInfo): string {
  return [info.electron ? `Electron ${info.electron}` : null, `${OS_NAME[info.os] ?? info.os} ${info.arch}`, info.demo ? "demo cameras" : null].filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------------------
// Camera accounts and sign-in (docs/ux/pages/settings.md, Camera accounts; docs/ux/pages/sign-in.md)

/** One brand's row in Camera accounts: `account.get` joined with its `auth.status` entry. */
export type AccountRow = {
  brand: string;
  label: string;
  signedIn: boolean;
  /** Waiting for a sign-in code. */
  pending: boolean;
  email: string | null;
  name: string | null;
  plan: string | null;
  cameras: number;
  keyIdLast4: string | null;
  since: string | null;
  storage: SessionStorageKind | null;
  setup: SetupView;
};

/** Every registered brand, in `account.get` order, with its sign-in state from `auth.status`. */
export function accountRows(accounts: ReadonlyArray<AccountSummary>, auth: AuthStatus | undefined): AccountRow[] {
  const status = new Map((auth?.brands ?? []).map((s) => [s.brand, s]));
  return accounts.map((a) => {
    const s = status.get(a.brand);
    return {
      brand: a.brand,
      label: a.label,
      signedIn: a.signedIn,
      pending: s?.pending ?? false,
      email: a.email,
      name: a.name,
      plan: a.plan,
      cameras: a.cameras,
      keyIdLast4: s?.keyIdLast4 ?? null,
      since: s?.since ?? null,
      storage: s?.storage ?? null,
      setup: a.setup,
    };
  });
}

/** The section's summary: "Wyze signed in · 7 cameras", "Not signed in to Wyze", or "No camera brand is set up". */
export function accountsSummary(rows: ReadonlyArray<AccountRow>): string {
  if (rows.length === 0) return "No camera brand is set up";
  const signedIn = rows.filter((r) => r.signedIn);
  if (signedIn.length === 0) return `Not signed in to ${nameList(rows.map((r) => r.label))}`;
  const cameras = signedIn.reduce((n, r) => n + r.cameras, 0);
  return `${nameList(signedIn.map((r) => r.label))} signed in · ${cameras} ${cameras === 1 ? "camera" : "cameras"}`;
}

/** "Dec 5, 2026": when a session started, for the "Signed in since" line. */
export function sinceText(iso: string | null, timeZone?: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone });
}

/** The Sign out… confirm: a reversible write, asked about because the camera keys go with the session. */
export function signOutAsk(label: string): { title: string; message: string; confirmLabel: string } {
  return {
    title: `Sign out of ${label}?`,
    message: `Your ${label} session and camera keys are forgotten on this computer, and its cameras leave the wall. Sign in again to bring them back.`,
    confirmLabel: "Sign out",
  };
}

/** The memory-only notice: shown in the dialog and on the account row when there is no OS keychain. */
export const MEMORY_ONLY = "No keychain found. You will sign in again next time Cam UI starts.";

// Sign-in steps ------------------------------------------------------------

/** One field of a brand's sign-in, as `account.get` shows it. */
export type SetupField = SetupView["fields"][number];

/**
 * Fields that make up an API key, asked on a step of their own with its own
 * explanation (sign-in.md, step 2). Chosen by the setup's field names, so any
 * brand whose sign-in takes a key id and key gets the same two steps; every
 * other brand gets one form with all its fields.
 */
export const KEY_FIELDS = ["keyId", "apiKey"] as const;

/** Where a person makes a Wyze API key (sign-in.md, step 2). */
export const KEY_CONSOLE_URL = "https://developer-api-console.wyze.com";

/** The form steps a brand's sign-in has before the code: [account fields, key fields], or one step with every field. */
export function formSteps(setup: SetupView): SetupField[][] {
  if (setup.kind !== "account") return [];
  const isKey = (f: SetupField) => (KEY_FIELDS as readonly string[]).includes(f.name);
  const keys = setup.fields.filter(isKey);
  const rest = setup.fields.filter((f) => !isKey(f));
  return keys.length === KEY_FIELDS.length && rest.length > 0 ? [rest, keys] : [setup.fields];
}

/** Whether a brand can be signed in to from Settings (it has an account to sign in to). */
export const canSignIn = (setup: SetupView): boolean => setup.kind === "account" && setup.fields.length > 0;

/** Where the dialog is. `form` is the index into formSteps; `code` waits for auth.login.verify; `cameras` shows camera.import. */
export type SignInStep = { kind: "form"; index: number } | { kind: "code" } | { kind: "cameras" };

/** The code step's lead: where the code comes from, from what the brand offered. */
export function codeLead(label: string, offered: ReadonlyArray<VerificationMethod>, hint: string | null): string {
  const where = offered.includes("totp")
    ? "from your authenticator app"
    : offered.includes("sms")
      ? hint
        ? `sent to ${hint}`
        : "sent to your phone"
      : offered.includes("email")
        ? hint
          ? `sent to ${hint}`
          : "sent to your email"
        : hint
          ? `sent to ${hint}`
          : "from your authenticator app or the message it sent";
  return `Your ${label} account has two-step verification. Enter the 6-digit code ${where}.`;
}

/** The code length the boxes take. Wyze's codes are 6 digits. */
export const CODE_LENGTH = 6;

/**
 * A failed sign-in, placed and worded for the dialog (sign-in.md, Errors):
 * the form step it shows on, its words, and when a rate limit ends.
 */
export type SignInProblem = { step: number; message: string; retryAt: number | null };

const keyFieldIssue = (e: ExecuteError) => (e.detail?.issues ?? []).some((i) => KEY_FIELDS.some((k) => i.path === `fields.${k}`));

/** Where and how a failed `auth.login.start` shows. `steps` is formSteps' length; `now` is epoch ms. */
export function loginProblem(e: ExecuteError, label: string, steps: number, now: number): SignInProblem {
  const last = Math.max(0, steps - 1);
  if (e.code === "rate_limited") {
    const sec = Math.max(1, Math.round(e.detail?.retryAfterSec ?? 60));
    return { step: last, message: `${label} is limiting sign-in attempts.`, retryAt: now + sec * 1000 };
  }
  // A rejected key shows on the key step; anything else about the account shows under the email and password.
  if (steps > 1 && (keyFieldIssue(e) || /\b(api key|key id)\b/i.test(e.message))) {
    return { step: last, message: `${label} did not accept this API key. Check it in the developer console, or make a new one.`, retryAt: null };
  }
  if (e.code === "network_error") return { step: last, message: `Could not reach ${label}. Check your connection and try again.`, retryAt: null };
  return { step: e.code === "bad_params" || e.code === "brand_error" ? 0 : last, message: e.message, retryAt: null };
}

/** A failed `auth.login.verify`: a wrong code, a rate limit, or the brand's words. */
export function verifyProblem(e: ExecuteError, label: string, now: number): { message: string; retryAt: number | null; wrong: boolean } {
  if (e.code === "rate_limited") {
    const sec = Math.max(1, Math.round(e.detail?.retryAfterSec ?? 60));
    return { message: `${label} is limiting sign-in attempts.`, retryAt: now + sec * 1000, wrong: false };
  }
  if (e.code === "brand_error") return { message: "That code didn't work. Try the newest one.", retryAt: null, wrong: true };
  if (e.code === "bad_params" && /no .* sign-in is waiting/i.test(e.message)) return { message: "This sign-in timed out. Go back and sign in again.", retryAt: null, wrong: false };
  return { message: e.message, retryAt: null, wrong: false };
}

/** Seconds left before a rate limit ends, or 0. */
export const secondsLeft = (retryAt: number | null, now: number): number => (retryAt === null ? 0 : Math.max(0, Math.ceil((retryAt - now) / 1000)));

/** "Try again in 4:59" (sign-in.md, Rate limited); the button stays disabled while it counts. */
export function countdownText(sec: number): string {
  if (sec <= 0) return "Try again now.";
  return `Try again in ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}.`;
}

// Cameras found ------------------------------------------------------------

/** How a found camera will stream (sign-in.md, step 4). */
export type FoundStatus = "local" | "cloud" | "ready" | "not_supported";

/** `text`: the brand's own words for the status when it gave them ("Missing connection details"). */
export type FoundCamera = { id: string; name: string; model: string; status: FoundStatus; text?: string };

const STATUS_WORDS: Record<string, FoundStatus> = {
  local: "local",
  lan: "local",
  "ready, local": "local",
  cloud: "cloud",
  relay: "cloud",
  remote: "cloud",
  ready: "ready",
  not_supported: "not_supported",
  unsupported: "not_supported",
  "not supported": "not_supported",
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/**
 * The Cameras found list from `camera.import`'s result (`{ cameras }` of
 * `{ camera, name, ready, status }`), or `camera.list`'s CameraViews.
 * `models` fills in each camera's model by id (import does not carry it).
 * A status word or label says local, through the brand, or not supported;
 * `ready: false` with other words keeps them ("Missing connection details").
 * Without either, a camera with no stream path is not supported.
 */
export function foundCameras(result: unknown, models: ReadonlyMap<string, string> = new Map()): FoundCamera[] {
  const list = Array.isArray(result) ? result : result && typeof result === "object" && Array.isArray((result as { cameras?: unknown }).cameras) ? (result as { cameras: unknown[] }).cameras : [];
  const out: FoundCamera[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const id = str(c.id) ?? str(c.camera) ?? "";
    const name = str(c.displayName) ?? str(c.name) ?? id;
    const word = str(c.status) ?? str(c.route);
    let status: FoundStatus | undefined = word ? STATUS_WORDS[word.toLowerCase()] : undefined;
    let text: string | undefined;
    if (!status && typeof c.ready === "boolean") {
      status = c.ready ? "ready" : "not_supported";
      if (word) text = word;
    }
    if (!status) {
      const path = c.path as { preferred?: unknown; override?: unknown } | null | undefined;
      status = path === undefined || (path && typeof path === "object" && (str(path.preferred) || str(path.override))) ? "ready" : "not_supported";
    }
    out.push({ id, name, model: str(c.modelName) ?? models.get(id) ?? str(c.model) ?? "", status, ...(text ? { text } : {}) });
  }
  return out;
}

/** "Ready, local", "Ready, through Wyze", "Ready", "Not supported", or the brand's own words. */
export function foundStatusText(status: FoundStatus, label: string, text?: string): string {
  if (text) return text;
  return status === "local" ? "Ready, local" : status === "cloud" ? `Ready, through ${label}` : status === "ready" ? "Ready" : "Not supported";
}

/** "7 cameras found" and "6 are ready.": the Cameras found title and lead. */
export function foundSummary(cameras: ReadonlyArray<FoundCamera>): { title: string; lead: string } {
  const n = cameras.length;
  const ready = cameras.filter((c) => c.status !== "not_supported").length;
  const title = n === 0 ? "No cameras found" : `${n} ${n === 1 ? "camera" : "cameras"} found`;
  const lead =
    n === 0
      ? "This account has no cameras yet. Add them in the brand's own app, then use Re-import in Settings, Cameras."
      : `${ready === n ? (n === 1 ? "It is ready." : `All ${n} are ready.`) : `${ready} ${ready === 1 ? "is" : "are"} ready.`} Connection keys are saved on this computer, so local cameras keep streaming without the cloud.`;
  return { title, lead };
}
