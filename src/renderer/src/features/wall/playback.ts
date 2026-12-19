import { createContext } from "react";

// Numeric counters only. Never retain an RTCStatsReport, which includes addresses.
export type VideoSample = {
  received: number;
  lost: number | null;
  dropped: number | null;
};

export async function sampleVideo(pc: RTCPeerConnection): Promise<VideoSample | null> {
  const stats = await pc.getStats();
  for (const stat of stats.values()) {
    if (stat.type !== "inbound-rtp" || stat.kind !== "video" || typeof stat.framesReceived !== "number") continue;
    return {
      received: stat.framesReceived,
      lost: typeof stat.packetsLost === "number" ? Math.max(0, stat.packetsLost) : null,
      dropped: stat.framesDropped ?? null,
    };
  }
  return null;
}

// Require two consecutive intervals of complete incoming frames without
// new packet loss. A single burst after an outage may still need an IDR.
export class DecoderWatch {
  private previous: VideoSample | null = null;
  private flowing = 0;

  reset() {
    this.previous = null;
    this.flowing = 0;
  }

  update(sample: VideoSample | null, gap: number) {
    const prev = this.previous;
    this.previous = sample;
    if (gap < 3000 || !sample || !prev || sample.received <= prev.received || sample.lost !== prev.lost) {
      this.flowing = 0;
      return false;
    }
    return ++this.flowing >= 2 && gap >= 5000;
  }
}

// One Camera visit, including retries and visits to settings categories.
// Count presentation callbacks separately from the source's reported fps.
export class Playback {
  first: number | null = null;
  last: number | null = null;
  receivedAt: number | null = null;
  reconnects = 0;
  fps: number | null = null;
  sample: VideoSample | null = null;
  private frames = 0;
  private since: number;
  private attached = false;

  constructor(private readonly started = performance.now()) {
    this.since = started;
  }

  attach(now: number) {
    if (this.attached) this.reconnects++;
    this.attached = true;
    this.sample = null;
    this.receivedAt = null;
    this.frames = 0;
    this.since = now;
    this.fps = null;
  }

  present(now: number) {
    this.first ??= Math.round(now - this.started);
    this.last = now;
    this.frames++;
  }

  update(sample: VideoSample | null, now: number) {
    if (sample && sample.received > (this.sample?.received ?? 0)) this.receivedAt = now;
    this.sample = sample;
  }

  tick(now: number) {
    if (now - this.since < 900) return;
    this.fps = Math.round(this.frames * 1000 / (now - this.since));
    this.since = now;
    this.frames = 0;
  }
}

export const PlaybackContext = createContext<Playback | null>(null);
