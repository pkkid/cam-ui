/**
 * The window's `cam-media://` scheme (docs/architecture/security.md#event-media).
 *
 * `cam-media://event/<id>/thumbnail|clip` answers an event's picture or clip
 * from core: `mediaResponse` runs the window-only `event.media` command
 * through `engine.execute` (src/core/media.ts) and never calls a backend
 * itself. It answers the bytes' type and honours byte ranges, so a
 * `<video>` can seek. An unknown or malformed ref, an event that is gone
 * and a kind the event has no media for all answer a bare 404; nothing in a
 * response, log or error names a brand URL.
 *
 * Only the app's own window may load the scheme: `mediaRequestAllowed` is
 * the session's `webRequest` check (a page of the app, never a top-level
 * navigation), and the window lockdown in src/main/index.ts still blocks
 * every other origin. No Electron values are imported, so tests drive both.
 */

import type { ExecuteResult } from "../core/errors";
import { type EventMediaResult, MEDIA_SCHEME, parseMediaUrl } from "../core/media";

/** Registered as privileged before the app is ready (`protocol.registerSchemesAsPrivileged`). */
export const MEDIA_SCHEME_PRIVILEGES = {
  scheme: MEDIA_SCHEME,
  // standard: real URLs with a host and path; secure: no mixed-content block; stream: <video> range requests.
  privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
} as const;

/** The `webRequest` filter for the scheme. */
export const MEDIA_URL_FILTER = { urls: [`${MEDIA_SCHEME}://*/*`] };

/** What a `webRequest` listener knows about a request. */
export type MediaRequestInfo = {
  resourceType: string;
  /** The requesting frame's URL; null when the frame is gone. */
  frameUrl: string | null;
  /** The URL of the web contents that asked; null when there is none. */
  contentsUrl: string | null;
};

/** True only for a subresource load by a page of the app itself. */
export function mediaRequestAllowed(req: MediaRequestInfo, isAppUrl: (url: string) => boolean): boolean {
  if (req.resourceType === "mainFrame" || req.resourceType === "subFrame") return false;
  if (!req.frameUrl || !req.contentsUrl) return false;
  return isAppUrl(req.frameUrl) && isAppUrl(req.contentsUrl);
}

/** Runs a command: the window engine's `execute`. */
export type Execute = (id: string, params: unknown) => Promise<ExecuteResult<unknown>>;

/** Status for each error code: 404 when the event or its media is not there, else the brand could not answer. */
function errorStatus(code: string): number {
  if (code === "bad_params" || code === "not_supported" || code === "unknown_command") return 404;
  if (code === "rate_limited" || code === "not_signed_in" || code === "camera_offline") return 503;
  return 502;
}

const bare = (status: number, extra: Record<string, string> = {}): Response =>
  new Response(null, { status, headers: { "Cache-Control": "no-store", ...extra } });

/**
 * The byte range a `Range` header asks for, inclusive, or "unsatisfiable".
 * Null means the whole body (no header, or one this does not parse, which
 * RFC 9110 says to ignore).
 */
export function parseRange(header: string | null, size: number): { start: number; end: number } | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    // A suffix: the last n bytes.
    const n = Number(m[2]);
    if (n === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

/** The response for one `cam-media://` request. Never throws. */
export async function mediaResponse(request: { url: string; method: string; headers: { get(name: string): string | null } }, execute: Execute): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return bare(405, { Allow: "GET, HEAD" });
  const ref = parseMediaUrl(request.url);
  if (!ref) return bare(404);
  let res: ExecuteResult<unknown>;
  try {
    res = await execute("event.media", { event: ref.event, kind: ref.kind });
  } catch {
    return bare(502);
  }
  if (!res.ok) return bare(errorStatus(res.error.code));
  const media = res.result as EventMediaResult;
  const size = media.data.byteLength;
  const base = { "Content-Type": media.mimeType, "Accept-Ranges": "bytes", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  const range = parseRange(request.headers.get("range"), size);
  if (range === "unsatisfiable") return bare(416, { "Content-Range": `bytes */${size}` });
  const body = (start: number, end: number) => (request.method === "HEAD" ? null : media.data.slice(start, end + 1));
  if (!range) return new Response(body(0, size - 1), { status: 200, headers: { ...base, "Content-Length": String(size) } });
  return new Response(body(range.start, range.end), {
    status: 206,
    headers: { ...base, "Content-Length": String(range.end - range.start + 1), "Content-Range": `bytes ${range.start}-${range.end}/${size}` },
  });
}
