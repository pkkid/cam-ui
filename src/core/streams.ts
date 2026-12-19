/**
 * The stream server client interface: what `stream.*` commands call. The
 * real client (spawn contract, private pipe, restarts) is src/core/streams/
 * (`createStreamClient`); the demo backend has its own (src/core/demo). The
 * renderer never sees the worker's pipe or token: SDP goes through
 * `stream.connect` over IPC. See docs/architecture/stream-server.md.
 */

import { BackendError } from "./errors";
import type { Camera, CameraId, Quality, StreamStatus, VoiceFormat } from "./model";
import type { CameraSetting, PtzAction } from "./streams/client";
import type { StreamCamera } from "./streams/protocol";

export type { CameraSetting, PtzAction } from "./streams/client";
export type { StreamCamera } from "./streams/protocol";

export type StreamCameraInfo = Pick<Camera, "id" | "on"> & Partial<Pick<Camera, "path">>;

export interface StreamServer {
  /** Every camera's stream status, or just one. Local only, cheap to poll. */
  status(camera?: CameraId, power?: readonly StreamCameraInfo[]): Promise<StreamStatus[]>;
  /** WebRTC signaling: an SDP offer in, the stream server's SDP answer out. */
  connect(camera: CameraId, offer: string): Promise<string>;
  talk?(camera: CameraId, viewer: string, action: "start" | "stop"): Promise<VoiceFormat | null>;
  /** Reconnects one camera's stream. Cached retries reuse the current path and credentials. */
  restart(camera: CameraId, cached?: boolean): Promise<void>;
  /**
   * Starts a stream server that gave up after repeated crashes again, so a
   * Retry can redial. Optional: stream servers that never give up skip it.
   */
  revive?(): Promise<void>;
  setQuality(camera: CameraId, quality: Quality): Promise<void>;
  /**
   * Pans or tilts a camera over its stream session (`camera.ptz.*`).
   * Optional: a stream server without it cannot pan, and the commands
   * answer `not_supported`.
   */
  ptz?(camera: CameraId, action: PtzAction): Promise<void>;
  /**
   * Sets night vision, the status light, flip or the logo over the camera's
   * stream session, for a backend that routes that capability there
   * (`onSession` in backend.ts). Optional: a stream server without it
   * answers `not_supported` through the commands. Wrappers and doubles:
   * `logOnFirstUse` and `keepQuality` (src/main/streamd.ts), the demo
   * streams, the fake stream server; `noStreams` leaves it out.
   */
  setting?(camera: CameraId, setting: CameraSetting): Promise<void>;
  /**
   * The cameras to serve, with their source URLs (secret: they go to the
   * stream server on stdin only). Resent whenever the list changes.
   * Optional: stream servers without real sources (demo, none) skip it.
   */
  setCameras?(cameras: StreamCamera[]): Promise<void>;
  /**
   * The cameras that have a stream source, as last read from their brands
   * (no brand call of its own), so a supported camera without one shows
   * "Missing connection details" instead of `connecting`. Null when not
   * known (a brand's sources could not be read). Optional: stream servers
   * without real sources (demo, none) skip it.
   */
  served?(): Promise<readonly CameraId[] | null>;
  /** Stops the stream server. Optional, as setCameras. */
  close?(): Promise<void>;
}

const NO_SERVER = "No stream server is running.";

/**
 * No stream server (an engine built without one, or a host whose
 * cam-ui-streamd binary is missing): status lists nothing, and anything
 * that would stream answers `stream_error`.
 */
export const noStreams: StreamServer = {
  status: async () => [],
  connect: async () => {
    throw new BackendError("stream_error", NO_SERVER);
  },
  restart: async () => {
    throw new BackendError("stream_error", NO_SERVER);
  },
  setQuality: async () => {
    throw new BackendError("stream_error", NO_SERVER);
  },
};
