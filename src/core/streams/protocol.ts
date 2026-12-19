/**
 * The wire contract between the engine and `cam-ui-streamd`: the ready line
 * on stdout, the config and control messages on stdin and the worker's JSON shapes.
 * Plain types and parsers only; see docs/architecture/stream-server.md.
 */

import {
  CAMERA_STATES,
  STREAM_ERROR_CODES,
  STREAM_ROUTES,
  type CameraId,
  type CameraState,
  type Quality,
  type StreamErrorCode,
  type StreamPath,
  type StreamRoute,
  type StreamStatus,
} from "../model";

/** One camera as the stream server gets it on stdin. `source` holds keys: it never leaves the engine except on stdin. */
export type StreamCamera = {
  onDemand?: boolean;
  id: CameraId;
  /** A worker source descriptor. Secret. */
  source: string;
  path: StreamPath | null;
  quality: Quality;
};

/** One JSON object per line on the stream server's stdin. */
/** `seq` numbers a camera list; streamd echoes it in its `applied` log line once the list is in `/status`. */
export type StdinMessage = { type: "hello"; token: string } | { type: "cameras"; cameras: StreamCamera[]; seq?: number } | { type: "quit" };

/** The first line the stream server prints on stdout. */
export type ReadyLine = { ready: true; protocol: 2 };

/** Parses the ready line, or returns null for anything else. */
export function parseReadyLine(line: string): ReadyLine | null {
  try {
    const v = JSON.parse(line) as unknown;
    if (typeof v !== "object" || v === null) return null;
    const o = v as Record<string, unknown>;
    if (o.ready !== true || o.protocol !== 2 || "port" in o) return null;
    return { ready: true, protocol: 2 };
  } catch {
    return null;
  }
}

/** The `seq` a stderr line acknowledges (`{"event":"applied","seq":N}`), or null for any other line. */
export function parseAppliedLine(line: string): number | null {
  try {
    const v = JSON.parse(line) as unknown;
    if (typeof v !== "object" || v === null) return null;
    const o = v as Record<string, unknown>;
    return o.event === "applied" && typeof o.seq === "number" && Number.isSafeInteger(o.seq) ? o.seq : null;
  } catch {
    return null;
  }
}

/** Encodes one stdin message as a line. */
export function encodeMessage(msg: StdinMessage): string {
  return `${JSON.stringify(msg)}\n`;
}

/** One camera in `GET /status`: `{"cameras":[...]}`. */
export type WireCameraStatus = {
  input?: StreamStatus["input"];
  onDemand?: boolean;
  id: CameraId;
  state: CameraState;
  path: StreamPath | null;
  route: StreamRoute | null;
  codec: "h264" | "h265" | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  kbps: number | null;
  viewers: number;
  since: string | null;
  lastError: { code: StreamErrorCode; message: string; at: string } | null;
};

export type WireStatus = { cameras: WireCameraStatus[] };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const oneOf = <T extends string>(v: unknown, values: readonly T[]): T | null => (values.includes(v as T) ? (v as T) : null);

/**
 * Maps `GET /status` to model statuses, dropping anything malformed. Throws on a body that is not the expected object.
 * An unknown route reads as null; an unknown `lastError.code` reads as `stream_error` (the camera still failed).
 */
export function parseStatus(body: unknown): StreamStatus[] {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { cameras?: unknown }).cameras)) {
    throw new Error("malformed status");
  }
  const out: StreamStatus[] = [];
  for (const raw of (body as { cameras: unknown[] }).cameras) {
    if (typeof raw !== "object" || raw === null) continue;
    const c = raw as Record<string, unknown>;
    const id = str(c.id);
    const state = oneOf(c.state, CAMERA_STATES);
    if (!id || !state) continue;
    const e = c.lastError as Record<string, unknown> | null | undefined;
    const lastError =
      e && typeof e === "object" && str(e.code) && str(e.message) && str(e.at)
        ? { ...(e.cause === "media_probe" || e.cause === "video_stopped" ? { cause: e.cause as "media_probe" | "video_stopped" } : {}),
            code: oneOf(e.code, STREAM_ERROR_CODES) ?? "stream_error", message: e.message as string, at: e.at as string }
        : null;
    const input = parseInput(c.input);
    out.push({
      camera: id,
      ...(input && state === "live" ? { input } : {}),
      ...(c.onDemand === true ? { onDemand: true } : {}),
      ...(c.talk === true ? { talk: true } : {}),
      state,
      path: str(c.path),
      route: oneOf(c.route, STREAM_ROUTES),
      codec: oneOf(c.codec, ["h264", "h265"] as const),
      width: num(c.width),
      height: num(c.height),
      fps: num(c.fps),
      kbps: num(c.kbps),
      viewers: num(c.viewers),
      since: str(c.since),
      lastError,
    });
  }
  return out;
}

function parseInput(raw: unknown): StreamStatus["input"] {
  if (!raw || typeof raw !== "object") return;
  const { missing, reordered, incomplete, keyframes, intervalMs } = raw as Record<string, unknown>;
  const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  if (count(missing) && count(reordered) && count(incomplete) && count(keyframes) && (intervalMs === null || count(intervalMs))) {
    return { missing, reordered, incomplete, keyframes, intervalMs };
  }
}
