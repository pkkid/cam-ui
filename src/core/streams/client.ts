/**
 * The real `StreamServer`: the stream server's HTTP API on 127.0.0.1, with
 * the bearer token on every request, over a `StreamdProcess` that it starts
 * on first use. Failures become `stream_error` with `detail.path` (the
 * camera's stream path) and `detail.status`; a 501 becomes `not_supported`.
 * Messages are fixed and safe: never the token, a source URL or a response
 * body. See docs/architecture/stream-server.md.
 */

import { BackendError, type ErrorDetail } from "../errors";
import type { CameraId, Quality, StreamStatus } from "../model";
import type { StreamServer } from "../streams";
import { type Endpoint, StreamdProcess, type StreamdOptions } from "./process";
import { parseStatus, type StreamCamera } from "./protocol";

export const REQUEST_TIMEOUT_MS = 15_000;
/** The only `lastError.message` surfaces see; `code` says what failed. */
export const STREAM_FAILED = "The stream failed.";

export type StreamClient = StreamServer & {
  setCameras(cameras: StreamCamera[]): Promise<void>;
  close(): Promise<void>;
  /** Stops the process until the next call needs it (which starts a new one). */
  stop(): Promise<void>;
  /** The process behind it, for logs and tests. */
  readonly process: StreamdProcess;
};

type Call = { method: "GET" | "POST"; path: string; camera?: CameraId; body?: string; type?: string };

export function createStreamClient(opts: StreamdOptions & { requestTimeoutMs?: number }): StreamClient {
  const proc = new StreamdProcess(opts);
  /** Stream path per camera, for `detail.path`. */
  const paths = new Map<CameraId, string | null>();

  const fail = (message: string, camera: CameraId | undefined, extra: ErrorDetail = {}): BackendError => {
    const path = camera !== undefined ? paths.get(camera) : undefined;
    return new BackendError("stream_error", message, { ...(path ? { path } : {}), ...extra });
  };

  const request = async (call: Call): Promise<Response> => {
    let ep: Endpoint;
    try {
      ep = await proc.ready();
    } catch (err) {
      const message = err instanceof BackendError ? err.message : "The stream server is not running.";
      throw fail(message, call.camera);
    }
    let res: Response;
    try {
      res = await fetch(`http://127.0.0.1:${ep.port}${call.path}`, {
        method: call.method,
        headers: { Authorization: `Bearer ${ep.token}`, ...(call.type ? { "Content-Type": call.type } : {}) },
        ...(call.body !== undefined ? { body: call.body } : {}),
        signal: AbortSignal.timeout(opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw fail("The stream server did not answer.", call.camera);
    }
    if (res.ok) return res;
    await res.body?.cancel().catch(() => {});
    if (res.status === 501) {
      throw new BackendError("not_supported", "This camera's stream does not support that.", { status: 501 });
    }
    if (res.status === 404) throw fail("The stream server does not know that camera.", call.camera, { status: 404 });
    if (res.status === 401) throw fail("The stream server refused the request.", call.camera, { status: 401 });
    throw fail("The stream server could not do that.", call.camera, { status: res.status });
  };

  const cam = (id: CameraId) => `/cameras/${encodeURIComponent(id)}`;

  return {
    process: proc,

    status: async (camera?: CameraId): Promise<StreamStatus[]> => {
      const res = await request({ method: "GET", path: "/status", ...(camera !== undefined ? { camera } : {}) });
      let all: StreamStatus[];
      try {
        all = parseStatus(await res.json());
      } catch {
        throw fail("The stream server sent a status it could not read.", camera);
      }
      // lastError reaches surfaces and streamd's text could carry a key: keep its code, use a fixed message.
      for (const s of all) if (s.lastError) s.lastError = { ...s.lastError, message: STREAM_FAILED };
      return camera === undefined ? all : all.filter((s) => s.camera === camera);
    },

    connect: async (camera, offer) => {
      const res = await request({ method: "POST", path: `${cam(camera)}/webrtc`, camera, body: offer, type: "application/sdp" });
      const answer = await res.text().catch(() => "");
      if (!answer.trim()) throw fail("The stream server sent no answer.", camera);
      return answer;
    },

    restart: async (camera) => {
      await request({ method: "POST", path: `${cam(camera)}/restart`, camera });
    },

    setQuality: async (camera, quality: Quality) => {
      await request({ method: "POST", path: `${cam(camera)}/quality`, camera, body: JSON.stringify({ quality }), type: "application/json" });
    },

    setCameras: async (cameras) => {
      paths.clear();
      for (const c of cameras) paths.set(c.id, c.path);
      proc.setCameras(cameras);
    },

    close: () => proc.close(),

    stop: async () => {
      paths.clear();
      await proc.stop();
    },
  };
}
