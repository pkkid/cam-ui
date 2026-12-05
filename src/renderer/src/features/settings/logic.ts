/**
 * Settings' pure logic, kept apart from the components so node tests can
 * import it (the components pull in the theme store, which needs a window):
 * section ids, the summary lines under each section title, the wall view
 * prefs parser, the wall order writes and the Edit groups plan.
 * Imports are relative (no `~`), as Mesh UI's tested renderer logic.
 */
import type { AuditList, AuditListEntry } from "../../../../core/audit";
import { nameList } from "../../../../core/format";
import type { AccessLevel, AccountSummary, AppInfo, CameraView, Quality } from "../../../../core/model";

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
