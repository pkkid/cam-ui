/**
 * app: Cam UI's own settings on this computer (settings.json): wall order,
 * groups, hidden cameras, local names, and the CLI and MCP access levels.
 * No brand calls; nothing here is ever sent to a brand. Access levels change
 * only in the window, so an agent cannot raise its own access.
 * See docs/architecture/commands.md#app.
 */

import { join } from "node:path";
import { z } from "zod";
import { ACCESS_LEVELS } from "../access";
import { type AuditList, readAudit } from "../audit";
import { CommandError } from "../errors";
import type { AccessLevel, AppInfo, AppSettings, CameraPrefs, CameraView, UpdateStatus } from "../model";
import { POLL } from "../poll";
import { type AnyCommand, type CommandContext, cameraParam, defineCommand, HOST_ONLY } from "../spec";
import { cameraView } from "./camera";

/** The updater's state, or `unsupported` where the host has no updater (CLI, MCP, tests). */
async function updateStatus(ctx: CommandContext): Promise<UpdateStatus> {
  const updater = ctx.host.actions?.update;
  if (updater) return updater.status();
  const { updateChannel } = await ctx.settings.get();
  return { state: "unsupported", version: null, channel: updateChannel, checkedAt: null, progress: null, error: null };
}

/** Longest group or local camera name. */
export const NAME_MAX = 64;
/** Most groups. */
export const GROUPS_MAX = 20;

const level = z.enum(ACCESS_LEVELS as [AccessLevel, ...AccessLevel[]]);
const groupName = z.string().trim().min(1).max(NAME_MAX);

/** Prefs without empty fields (false, null), so settings.json stays small. Null when nothing is left. */
function tidy(prefs: CameraPrefs): CameraPrefs | null {
  const out: CameraPrefs = {};
  if (prefs.hidden) out.hidden = true;
  if (prefs.group) out.group = prefs.group;
  if (typeof prefs.order === "number") out.order = prefs.order;
  if (prefs.name) out.name = prefs.name;
  if (prefs.path) out.path = prefs.path;
  if (prefs.quality) out.quality = prefs.quality;
  return Object.keys(out).length ? out : null;
}

function windowUpdater(ctx: CommandContext) {
  const updater = ctx.host.actions?.update;
  if (ctx.surface !== "ui" || !updater) throw new CommandError("bad_params", HOST_ONLY);
  return updater;
}

export const commands: AnyCommand[] = [
  defineCommand({
    id: "app.settings.get",
    label: "App settings",
    description:
      "Cam UI's own settings on this computer (settings.json): groups, per-camera wall order, group, hidden flag, local name and stream path, the snapshot folder, and command line and agent access. Never a secret.",
    icon: "settings",
    params: z.object({}),
    effect: "query",
    scope: "app",
    topic: "settings",
    poll: POLL.app,
    run: (ctx): Promise<AppSettings> => ctx.settings.get(),
  }),

  defineCommand({
    id: "app.settings.set",
    label: "Update preferences",
    description: "Set automatic app update checks and the release channel.",
    icon: "settings",
    params: z.object({ autoUpdate: z.boolean().optional(), updateChannel: z.enum(["latest", "beta"]).optional() }),
    effect: "write",
    scope: "app",
    invalidates: ["settings"],
    run: async (ctx, patch): Promise<AppSettings> => {
      if (patch.autoUpdate === undefined && !patch.updateChannel) throw new CommandError("bad_params", "Give autoUpdate or updateChannel.");
      return ctx.settings.update(patch);
    },
  }),

  defineCommand({
    id: "app.update.check",
    label: "Check for updates",
    description: "Checks for a new version of Cam UI now. Only in the Cam UI window.",
    icon: "refresh-cw",
    params: z.object({}),
    effect: "write",
    surfaces: ["ui", "cli"],
    scope: "app",
    run: (ctx): Promise<UpdateStatus> => windowUpdater(ctx).check(),
  }),

  defineCommand({
    id: "app.update.install",
    label: "Restart to update",
    description: "Restarts Cam UI to install the update it downloaded. Camera settings stay unchanged. Only in the Cam UI window.",
    icon: "download",
    params: z.object({}),
    effect: "write",
    surfaces: ["ui", "cli"],
    scope: "app",
    run: async (ctx): Promise<{ restarting: true; version: string | null }> => {
      const updater = windowUpdater(ctx);
      const status = await updater.status();
      if (status.state !== "ready") throw new CommandError("bad_params", "No update is ready to install.");
      await updater.install();
      return { restarting: true, version: status.version };
    },
  }),

  defineCommand({
    id: "app.info",
    label: "About Cam UI",
    description: "This copy of Cam UI: its version, the Electron version, the operating system and whether it runs on demo cameras. Never a path or secret.",
    icon: "info",
    params: z.object({}),
    effect: "query",
    scope: "app",
    run: async (ctx): Promise<AppInfo> => ({
      version: ctx.host.version,
      install: ctx.host.install ?? "dev",
      update: await updateStatus(ctx),
      electron: ctx.host.electron,
      os: process.platform,
      arch: process.arch,
      demo: ctx.host.demo,
    }),
  }),

  defineCommand({
    id: "app.cameras.set",
    label: "Camera wall settings",
    description:
      "Local choices for one camera: hide it from the wall, put it in a group (null for none), set its wall position (lowest first, null for automatic) or give it a local name (null for the brand's). Local only: nothing is sent to the brand.",
    icon: "layout-grid",
    params: z.object({
      camera: cameraParam,
      hidden: z.boolean().optional().describe("true leaves the camera off the wall; it stays in the palette and on Camera."),
      group: groupName.nullable().optional().describe("A group from app.groups.set, or null for none."),
      order: z.number().int().min(0).max(9999).nullable().optional().describe("Wall position, lowest first; null for automatic (after ordered cameras, by name)."),
      name: z.string().trim().max(NAME_MAX).nullable().optional().describe("A local display name; null or empty for the brand's name."),
    }),
    effect: "write",
    scope: "app",
    // A local name shows in event.list too.
    invalidates: ["cameras", "settings", "events"],
    run: async (ctx, p): Promise<CameraView> => {
      if (p.hidden === undefined && p.group === undefined && p.order === undefined && p.name === undefined) {
        throw new CommandError("bad_params", "Give hidden, group, order or name.");
      }
      const camera = await ctx.resolve(p.camera);
      const settings = await ctx.settings.get();
      const prefs: CameraPrefs = { ...settings.cameras[camera.id] };
      if (p.hidden !== undefined) prefs.hidden = p.hidden;
      if (p.group !== undefined) {
        if (p.group === null) prefs.group = null;
        else {
          const group = settings.groups.find((g) => g.toLowerCase() === p.group?.toLowerCase());
          if (!group) throw new CommandError("bad_params", `No group named "${p.group}". Add it with app.groups.set first.`);
          prefs.group = group;
        }
      }
      if (p.order !== undefined) prefs.order = p.order;
      if (p.name !== undefined) prefs.name = p.name ? p.name : null;
      const cameras = { ...settings.cameras };
      const clean = tidy(prefs);
      if (clean) cameras[camera.id] = clean;
      else delete cameras[camera.id];
      const next = await ctx.settings.update({ cameras });
      const stream = await ctx.streams.status(camera.id, [camera]).catch(() => []);
      return cameraView(camera, next, stream.find((s) => s.camera === camera.id));
    },
  }),

  defineCommand({
    id: "app.cameras.order",
    label: "Reorder cameras",
    description: "Updates wall positions together in one local settings change. Other camera preferences stay unchanged.",
    icon: "layout-grid",
    params: z.object({ positions: z.array(z.object({ camera: cameraParam, order: z.number().int().min(0).max(9999) })).min(1).max(10000) }),
    effect: "write",
    scope: "app",
    invalidates: ["cameras", "settings"],
    run: async (ctx, { positions }) => {
      const changes = new Map<string, number>();
      const used = new Set<number>();
      for (const { camera, order } of positions) {
        const { id } = await ctx.resolve(camera);
        if (changes.has(id) || used.has(order)) throw new CommandError("bad_params", "Give each camera and position only once.");
        changes.set(id, order);
        used.add(order);
      }
      const cameras = { ...(await ctx.settings.get()).cameras };
      for (const [id, order] of changes) cameras[id] = { ...cameras[id], order };
      await ctx.settings.update({ cameras });
      return { updated: changes.size };
    },
  }),

  defineCommand({
    id: "app.groups.set",
    label: "Camera groups",
    description: "Sets the wall's group names, in order. Cameras in a group that is left out are moved to no group. Local only.",
    icon: "layers",
    params: z.object({
      groups: z.array(groupName).max(GROUPS_MAX).describe("Group names, in order; an empty list removes every group."),
    }),
    effect: "write",
    scope: "app",
    invalidates: ["cameras", "settings"],
    run: async (ctx, p): Promise<AppSettings> => {
      const seen = new Set<string>();
      for (const g of p.groups) {
        const key = g.toLowerCase();
        if (seen.has(key)) throw new CommandError("bad_params", `The group "${g}" is listed twice.`);
        seen.add(key);
      }
      const settings = await ctx.settings.get();
      const cameras: AppSettings["cameras"] = {};
      for (const [id, prefs] of Object.entries(settings.cameras)) {
        // A group renamed only in case keeps its cameras; one left out loses them.
        const group = prefs.group ? (p.groups.find((g) => g.toLowerCase() === prefs.group?.toLowerCase()) ?? null) : null;
        const clean = tidy({ ...prefs, group });
        if (clean) cameras[id] = clean;
      }
      return ctx.settings.update({ groups: [...p.groups], cameras });
    },
  }),

  defineCommand({
    id: "app.access.set",
    label: "Command line and agent access",
    description:
      "Sets how much the command line and MCP agents may run (off, read only, changes or full access), and whether they may reveal secrets or get pictures from cameras (both off by default, at every level). The window is never limited. Only in the Cam UI window, so an agent cannot raise its own access.",
    icon: "shield",
    params: z.object({
      cli: level.optional().describe("Access for cam-ui run and the other CLI commands."),
      mcp: level.optional().describe("Access for MCP agents (cam-ui mcp)."),
      secrets: z.boolean().optional().describe("Reveal secrets: whether the command line and agents may run commands that show a secret."),
      images: z.boolean().optional().describe("Allow camera images: whether the command line and agents may take snapshots, get event thumbnails and save clips."),
    }),
    effect: "write",
    scope: "app",
    invalidates: ["settings"],
    run: async (ctx, p): Promise<AppSettings> => {
      // Checked here as well as hidden from MCP: the CLI and agents never change their own access.
      if (ctx.surface !== "ui") throw new CommandError("bad_params", HOST_ONLY);
      const patch: Partial<AppSettings> = {};
      if (p.cli) patch.cliAccess = p.cli;
      if (p.mcp) patch.mcpAccess = p.mcp;
      if (p.secrets !== undefined) patch.revealSecrets = p.secrets;
      if (p.images !== undefined) patch.allowImages = p.images;
      if (Object.keys(patch).length === 0) throw new CommandError("bad_params", "Give cli, mcp, secrets or images.");
      return ctx.settings.update(patch);
    },
  }),

  defineCommand({
    id: "app.audit.list",
    label: "Recent CLI and agent commands",
    description:
      "Commands run from the command line and MCP agents this week, from the audit log: newest first (since a time when given), a count per day, and how many were refused for want of confirm. Never their results.",
    icon: "history",
    params: z.object({
      since: z.iso.datetime({ offset: true }).optional().describe("Only entries at or after this ISO 8601 time."),
      limit: z.number().int().min(1).max(200).optional().describe("Most entries to list (default 20)."),
    }),
    effect: "query",
    scope: "app",
    topic: "audit",
    poll: POLL.app,
    run: async (ctx, p): Promise<AuditList> => {
      const path = ctx.host.configDir ? join(ctx.host.configDir, "audit.jsonl") : null;
      const limit = p.limit ?? 20;
      if (p.since === undefined) return readAudit(path, { now: ctx.now(), limit });
      const since = Date.parse(p.since);
      const all = await readAudit(path, { now: ctx.now(), limit: Number.MAX_SAFE_INTEGER });
      return { ...all, entries: all.entries.filter((e) => Date.parse(e.at) >= since).slice(0, limit) };
    },
  }),
];
