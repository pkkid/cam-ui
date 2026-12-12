/**
 * Poll intervals and cache lifetimes, the one table every surface shares.
 *
 * Polling is driven by surfaces: a spec's `poll` comes from POLL and is
 * reported by `engine.commands()`. TTLs sit a little under the poll interval,
 * so a poll always reaches the backend while two views share one request.
 *
 * Hotspot: small additive edits by any story.
 */

/** Poll intervals in seconds. */
export const POLL = {
  /** camera.list, camera.get */
  cameras: 60,
  /** stream.status (local only) */
  streams: 2,
  /** event.list on Events */
  events: 30,
  /** account.get, auth.status */
  account: 300,
  /** app.settings.get and app.audit.list on Settings (another process may change them) */
  app: 60,
} as const;

/** Cache topics. A query reads one; a write invalidates some. */
export type Topic = "account" | "cameras" | "streams" | "events" | "settings" | "audit";

const MIN = 60;

/** Cache lifetime per topic, in seconds. 0 means never cached. */
export const TTL: Record<Topic, number> = {
  account: 4 * MIN,
  cameras: 50,
  streams: 0,
  events: 25,
  settings: 0,
  audit: 0,
};

/**
 * After a write, reads of its topics fetched in this window expire at its end,
 * so the read after it sees the brand's new state even when it is slow to apply it.
 */
export const WRITE_SETTLE_SEC = 2;

/** Maximum age for a device read reused on settings entry. No polling. */
export const SETTINGS_FRESH_SEC = 50;

/** Polls are jittered by up to this fraction. */
export const POLL_JITTER = 0.1;

/** A poll delay in ms with up to 10 percent jitter. `random` is injectable for tests. */
export function pollDelayMs(seconds: number, random: () => number = Math.random): number {
  return Math.round(seconds * 1000 * (1 + POLL_JITTER * random()));
}
