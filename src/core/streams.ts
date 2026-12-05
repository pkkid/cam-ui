/**
 * The stream server client interface: what `stream.*` commands call. The
 * real client (spawn contract, HTTP API, health) lands in M2 under
 * src/core/streams/; the demo backend has its own (src/core/demo). The
 * renderer never sees the stream server's port or token: SDP goes through
 * `stream.connect` over IPC. See docs/architecture/stream-server.md.
 */

import { BackendError } from "./errors";
import type { CameraId, Quality, StreamStatus } from "./model";

export interface StreamServer {
  /** Every camera's stream status, or just one. Local only, cheap to poll. */
  status(camera?: CameraId): Promise<StreamStatus[]>;
  /** WebRTC signaling: an SDP offer in, the stream server's SDP answer out. */
  connect(camera: CameraId, offer: string): Promise<string>;
  /** Reconnects one camera's stream. */
  restart(camera: CameraId): Promise<void>;
  setQuality(camera: CameraId, quality: Quality): Promise<void>;
}

const NOT_YET = "The stream server comes in a later milestone.";

/**
 * The stream server before M2: status lists nothing, and anything that would
 * stream answers `stream_error`.
 */
export const noStreams: StreamServer = {
  status: async () => [],
  connect: async () => {
    throw new BackendError("stream_error", NOT_YET);
  },
  restart: async () => {
    throw new BackendError("stream_error", NOT_YET);
  },
  setQuality: async () => {
    throw new BackendError("stream_error", NOT_YET);
  },
};
