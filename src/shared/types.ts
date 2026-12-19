/**
 * Types shared by main, preload and renderer: the `window.cam` bridge. The
 * data model itself lives in src/core/model.ts; this file only re-exports
 * what crosses the bridge. Nothing here may carry a token, key or
 * `StreamSource` (docs/architecture/security.md#process-boundaries).
 *
 * Hotspot: small additive edits by anyone.
 */

import type { ThemeDownloadResult, ThemeSearchResult, ThemeSearchSort } from "./vscode-theme";
import type { ExecuteOptions } from "../core/engine";
import type { ExecuteError, ExecuteResult } from "../core/errors";
import type { HostEvent, SessionStorageKind } from "../core/model";
import type { CommandInfo } from "../core/registry";

export type { CommandInfo, ExecuteError, ExecuteOptions, ExecuteResult, HostEvent };

/** IPC channel names: one per bridge call, plus the outbound channels. */
export const IPC = {
  themeSearch: "cam:theme-search",
  themeDownload: "cam:theme-download",
  saveFile: "cam:save-file",
  execute: "cam:execute",
  commands: "cam:commands",
  /** Host events, main to renderer. */
  event: "cam:event",
  titlebar: "cam:titlebar",
  /** Keys main caught before the page (Ctrl+R, Cmd+R, F5), main to renderer. */
  caughtKey: "cam:caught-key",
} as const;

export type SaveFileResult =
  | { status: "saved"; name: string }
  | { status: "canceled" }
  | { status: "failed"; message: string };

export type TitlebarColors = {
  color: string;
  symbolColor: string;
};

/** Where a brand's session is kept: the OS keychain, or memory for this launch. */
export type SessionStorage = SessionStorageKind;

/** The API the preload script exposes to the renderer as `window.cam`. */
export type CamApi = {
  searchThemes(query: string, sort: ThemeSearchSort): Promise<ThemeSearchResult>;
  downloadThemes(extensionId: string): Promise<ThemeDownloadResult>;
  saveFile(name: string, text: string): Promise<SaveFileResult>;
  platform: "darwin" | "linux" | "win32" | (string & {});
  /**
   * The only data path. Never throws; IPC failures come back as `network_error`.
   * `{ fresh: true }` skips the engine's cached answer for a query (Refresh).
   */
  execute<R = unknown>(id: string, params?: unknown, options?: ExecuteOptions): Promise<ExecuteResult<R>>;
  /** The command registry as JSON. */
  commands(): Promise<CommandInfo[]>;
  /** Host events (session.changed, demo.changed). Returns an unsubscribe. */
  on(listener: (event: HostEvent) => void): () => void;
  /** The native window controls' colours on Windows and Linux. Window-only, not a command. */
  setTitlebarColors(colors: TitlebarColors): void;
  /**
   * A key combination main caught before the page could see it (Ctrl+R, Cmd+R
   * or F5, which would otherwise reload the window), as shortcut text
   * ("ctrl+KeyR", "meta+KeyR", "F5"). The renderer's shortcut registry runs
   * whatever is bound to it. Returns an unsubscribe.
   */
  onCaughtKey(listener: (combo: string) => void): () => void;
};
