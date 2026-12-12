/**
 * The real `StreamServer`: the worker's private control pipe, with
 * the bearer token on every request, over a `StreamdProcess` that it starts
 * on first use. Failures become `stream_error` with `detail.path` (the
 * camera's stream path) and `detail.status`; a 501 becomes `not_supported`.
 * Messages are fixed and safe: never the token, a source URL or a response
 * body. See docs/architecture/stream-server.md.
 */

import { BackendError, type ErrorDetail } from "../errors";
import type { CameraAction, CameraId, NightVision, Quality, StreamStatus } from "../model";
import type { StreamServer } from "../streams";
import { type Endpoint, FAILED_MESSAGE, StreamdProcess, type StreamdOptions } from "./process";
import { parseStatus, type StreamCamera } from "./protocol";

export const REQUEST_TIMEOUT_MS = 15_000;
/** The only `lastError.message` surfaces see; `code` says what failed. */
export const STREAM_FAILED = "The stream failed.";

/** The pan and tilt actions the stream server takes (not presets). */
export type PtzAction = Extract<CameraAction, { kind: "ptz_move" | "ptz_goto" | "ptz_home" }>;

/** The JSON body of `POST /cameras/{id}/ptz` for an action. */
export function ptzBody(action: PtzAction): string {
  switch (action.kind) {
    case "ptz_move":
      return JSON.stringify({ direction: action.direction, steps: action.steps });
    case "ptz_goto":
      return JSON.stringify({ pan: action.pan, tilt: action.tilt });
    case "ptz_home":
      return JSON.stringify({ home: true });
  }
}

/**
 * One camera setting sent over the camera's stream session
 * (`camera.night_vision.set`, `.status_light.set`, `.flip.set`,
 * `camera.logo.set` when the backend routes them there).
 */
export type CameraSetting = { name: "night_vision"; value: NightVision } | { name: "status_light" | "flip" | "logo"; value: boolean };

/** The JSON body of `POST /cameras/{id}/settings` for a setting. */
export function settingBody(setting: CameraSetting): string {
  return JSON.stringify({ name: setting.name, value: setting.value });
}

export type StreamClient = StreamServer & {
  /**
   * Pans or tilts a camera over its stream session. `not_supported` (501)
   * when the camera cannot pan, `camera_offline` (409) while its stream is
   * not connected, `stream_error` (400) for a move out of range.
   */
  ptz(camera: CameraId, action: PtzAction): Promise<void>;
  /**
   * Sets one camera setting over its stream session. `not_supported` (501)
   * when the camera's source does not offer it, `camera_offline` (409)
   * while its stream is not connected, `stream_error` for a failed write.
   */
  setting(camera: CameraId, setting: CameraSetting): Promise<void>;
  setCameras(cameras: StreamCamera[]): Promise<void>;
  close(): Promise<void>;
  /** Stops the process until the next call needs it (which starts a new one). */
  stop(): Promise<void>;
  /** Starts the process again after it gave up on repeated crashes (Retry). Otherwise does nothing. */
  revive(): Promise<void>;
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
      res = await ep.request({
        method: call.method, path: call.path,
        ...(call.type ? { contentType: call.type } : {}),
        ...(call.body !== undefined ? { body: call.body } : {}),
      }, opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
    } catch {
      throw fail("The stream server did not answer.", call.camera);
    }
    if (res.ok) return res;
    await res.body?.cancel().catch(() => {});
    if (res.status === 501) {
      throw new BackendError("not_supported", "This camera's stream does not support that.", { status: 501 });
    }
    if (res.status === 409) throw new BackendError("camera_offline", "The camera's stream is not connected.", { status: 409 });
    if (res.status === 404) throw fail("The stream server does not know that camera.", call.camera, { status: 404 });
    if (res.status === 401) throw fail("The stream server refused the request.", call.camera, { status: 401 });
    throw fail("The stream server could not do that.", call.camera, { status: res.status });
  };

  const cam = (id: CameraId) => `/cameras/${encodeURIComponent(id)}`;

  return {
    process: proc,

    status: async (camera?: CameraId): Promise<StreamStatus[]> => {
      // Given up after repeated crashes: every camera it was serving is offline with that cause, until a Retry revives it.
      const failedAt = proc.failedAt;
      if (failedAt !== null) {
        const at = new Date(failedAt).toISOString();
        const all = [...paths].map(([id, path]): StreamStatus => ({
          camera: id,
          state: "offline",
          path,
          route: null,
          codec: null,
          width: null,
          height: null,
          fps: null,
          kbps: null,
          viewers: 0,
          since: null,
          lastError: { code: "stream_error", message: FAILED_MESSAGE, at, cause: "gave_up" },
        }));
        return camera === undefined ? all : all.filter((s) => s.camera === camera);
      }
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

    talk: async (camera, viewer, action) => {
      const res = await request({ method: "POST", path: `${cam(camera)}/talk/${encodeURIComponent(viewer)}/${action}`, camera });
      if (action === "stop") return null;
      const f = await res.json().catch(() => null) as { codec?: unknown; rate?: unknown } | null;
      if ((f?.codec !== "pcm" && f?.codec !== "aac") || typeof f.rate !== "number" || !Number.isInteger(f.rate) || f.rate < 8000 || f.rate > 48000) {
        throw fail("The stream server sent an invalid audio format.", camera);
      }
      return { codec: f.codec, rate: f.rate };
    },

    restart: async (camera) => {
      await request({ method: "POST", path: `${cam(camera)}/restart`, camera });
    },

    setQuality: async (camera, quality: Quality) => {
      await request({ method: "POST", path: `${cam(camera)}/quality`, camera, body: JSON.stringify({ quality }), type: "application/json" });
    },

    ptz: async (camera, action) => {
      await request({ method: "POST", path: `${cam(camera)}/ptz`, camera, body: ptzBody(action), type: "application/json" });
    },

    setting: async (camera, setting) => {
      await request({ method: "POST", path: `${cam(camera)}/settings`, camera, body: settingBody(setting), type: "application/json" });
    },

    setCameras: async (cameras) => {
      paths.clear();
      for (const c of cameras) paths.set(c.id, c.path);
      // Resolves on streamd's applied echo of this list (or its timeout), so a caller knows the sources are in.
      await proc.setCameras(cameras);
    },

    close: () => proc.close(),

    revive: async () => {
      if (proc.status === "failed") await proc.start();
    },

    stop: async () => {
      paths.clear();
      await proc.stop();
    },
  };
}
