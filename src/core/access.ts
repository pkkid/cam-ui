/**
 * Access levels: how much the command line and MCP agents may run, set by
 * the user in the window (Settings, Command line and agents). The window is
 * never limited. Two switches hold at every level: Reveal secrets for
 * `sensitive: "secret"` queries and Allow camera images for
 * `sensitive: "image"` commands. Ported from Mesh UI; see
 * docs/architecture/security.md#access-levels.
 *
 * The engine checks a grant through its `authorize` hook: hosts build one
 * with `accessControl(settings, surface)` and pass `authorize` to
 * `createEngine`, and the MCP server lists tools by `grant()`.
 */

import type { EngineOptions } from "./engine";
import type { AccessLevel, AppSettings, Effect } from "./model";
import type { SettingsStore, Surface } from "./spec";

export const ACCESS_LEVELS: readonly AccessLevel[] = ["off", "read", "changes", "full"];

/** The settings field that holds each limited surface's level. */
export const ACCESS_SETTING = { cli: "cliAccess", mcp: "mcpAccess" } as const;

/** Defaults when settings.json has no level (security.md): CLI Full access, MCP Changes. */
export const DEFAULT_ACCESS: Record<LimitedSurface, AccessLevel> = { cli: "full", mcp: "changes" };

export type LimitedSurface = Exclude<Surface, "ui">;

/** What a limited surface may run: its level, and the Reveal secrets and Allow camera images switches shared by the CLI and MCP. */
export type Grant = { level: AccessLevel; secrets: boolean; images: boolean };

/** What the check needs from a command spec or its info. */
export type Gated = { effect: Effect; sensitive?: "secret" | "image" | null; access?: "full" | null };

/** The names the refusal uses, as in the window. */
const SURFACE_NAME = { cli: "The command line", mcp: "The MCP server" } as const;
const LEVEL_NAME: Record<AccessLevel, string> = { off: "Off", read: "Read only", changes: "Changes", full: "Full access" };
const WHERE = "Change it in Cam UI, Settings, Command line and agents.";

/** A sensitive query whose whole result is a secret (a key), so it needs Reveal secrets. */
export const isSecret = (cmd: Gated): boolean => cmd.sensitive === "secret" && cmd.effect === "query";

/** A command that returns or saves a picture from a camera, so it needs Allow camera images. */
export const isImage = (cmd: Gated): boolean => cmd.sensitive === "image";

/** Whether a level allows a command by its effect; `access: "full"` needs Full access whatever the effect. */
function levelAllows(level: AccessLevel, cmd: Gated): boolean {
  if (cmd.access === "full") return level === "full";
  switch (level) {
    case "off":
      return false;
    case "read":
      return cmd.effect === "query";
    case "changes":
      return cmd.effect !== "destructive";
    case "full":
      return true;
  }
}

/** Whether a grant allows a command: the level decides by effect, a secret also needs Reveal secrets and an image Allow camera images. */
export function allows(grant: Grant, cmd: Gated): boolean {
  return levelAllows(grant.level, cmd) && (grant.secrets || !isSecret(cmd)) && (grant.images || !isImage(cmd));
}

/** The access_denied message for a refused command, or null when the grant allows it. */
export function denial(surface: LimitedSurface, grant: Grant, cmd: Gated & { id: string }): string | null {
  if (allows(grant, cmd)) return null;
  const who = SURFACE_NAME[surface];
  if (grant.level === "off") return `${who} is turned off. ${WHERE}`;
  if (levelAllows(grant.level, cmd)) {
    if (isImage(cmd)) return `${cmd.id} shows a picture from a camera, and Allow camera images is off for the command line and agents. ${WHERE}`;
    return `${cmd.id} shows a secret, and Reveal secrets is off for the command line and agents. ${WHERE}`;
  }
  const what =
    cmd.access === "full"
      ? "needs Full access"
      : cmd.effect === "destructive"
        ? "cannot be undone"
        : cmd.effect === "disruptive"
          ? "stops a camera watching or disturbs people near it"
          : "changes a camera or a setting";
  return `${cmd.id} ${what}, and ${who.charAt(0).toLowerCase()}${who.slice(1)} is set to ${LEVEL_NAME[grant.level]}. ${WHERE}`;
}

/** A level read from settings.json, falling back to the default for anything unknown. */
export function levelOf(value: unknown, fallback: AccessLevel): AccessLevel {
  return (ACCESS_LEVELS as readonly unknown[]).includes(value) ? (value as AccessLevel) : fallback;
}

/** The grant settings give a limited surface. Unknown levels fall back to the default; the switches are on only when exactly true. */
export function grantFrom(settings: Partial<AppSettings>, surface: LimitedSurface): Grant {
  return {
    level: levelOf(settings[ACCESS_SETTING[surface]], DEFAULT_ACCESS[surface]),
    secrets: settings.revealSecrets === true,
    images: settings.allowImages === true,
  };
}

/** Everything allowed: the window, and demo runs. */
export const FULL_GRANT: Grant = { level: "full", secrets: true, images: true };

export type AccessControl = {
  /** The grant now, read fresh from settings (the window may change it while an MCP server runs). */
  grant(): Promise<Grant>;
  /** The engine's `authorize` hook: the access_denied message, or null. */
  authorize: NonNullable<EngineOptions["authorize"]>;
};

/**
 * Access for one engine. `surface` null (the window, or a demo run that
 * changes nothing real) is never limited. Settings are read again on every
 * call (`reload` when the store has it), so a level changed in the window
 * applies to the next call.
 */
export function accessControl(settings: SettingsStore, surface: Surface | null): AccessControl {
  const limited: LimitedSurface | null = surface === "cli" || surface === "mcp" ? surface : null;
  const grant = async (): Promise<Grant> => {
    if (!limited) return FULL_GRANT;
    const current = await (settings.reload ? settings.reload() : settings.get());
    return grantFrom(current, limited);
  };
  return {
    grant,
    authorize: async (cmd) => (limited ? denial(limited, await grant(), cmd.spec) : null),
  };
}
