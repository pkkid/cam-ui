import { useEffect, useState } from "react";
import type { CameraView, Quality, StreamStatus } from "../../../../core/model";

type Sample = Pick<StreamStatus, "input" | "since" | "state" | "lastError" | "height">;

/** Only camera-side damage counts. A local decoder freeze has its own recovery. */
export class QualityWatch {
  reduced = false;
  private previous?: Pick<Sample, "input" | "since"> & { failure?: string };
  private trouble?: number;
  private healthy?: number;
  private observed?: number;

  update(stream: Sample, displaying: boolean, now: number) {
    const prev = this.previous;
    this.previous = { input: stream.input, since: stream.since, failure: stream.lastError?.at };
    const damaged = stream.input && prev?.input && stream.since === prev.since &&
      (stream.input.incomplete > prev.input.incomplete || stream.input.missing > prev.input.missing);
    const failed = stream.state === "offline" && stream.lastError && stream.lastError.at !== prev?.failure;
    if (damaged || failed) {
      if (this.trouble !== undefined && now - this.trouble <= 12_000) this.reduced = true;
      this.trouble = now;
    }
    if (!displaying || stream.state !== "live" || !stream.height || stream.height >= 720 || damaged ||
        prev?.since !== stream.since || now - (this.observed ?? now) > 5000) {
      this.healthy = undefined;
    } else if (this.reduced) {
      this.healthy ??= now;
      if (now - this.healthy >= 30_000) {
        this.reduced = false;
        this.healthy = this.trouble = undefined;
      }
    }
    this.observed = now;
    return this.reduced;
  }
}

// Carry the cooldown between Wall and Camera. Retaining counters never keeps a viewer alive.
const watches = new Map<string, { watch: QualityWatch; expiry?: ReturnType<typeof setTimeout> }>();

export function useReducedQuality(camera: CameraView, stream: StreamStatus | undefined, saved: Quality | undefined, displaying: boolean) {
  const id = camera.id;
  const enabled = !saved && stream?.path !== "webrtc" && camera.capabilities.includes("quality");
  const [reduced, setReduced] = useState(() => watches.get(id)?.watch.reduced ?? false);
  useEffect(() => {
    const entry = watches.get(id) ?? { watch: new QualityWatch() };
    clearTimeout(entry.expiry);
    if (!enabled) {
      watches.delete(id);
      setReduced(false);
      return;
    }
    watches.set(id, entry);
    return () => {
      entry.expiry = setTimeout(() => watches.delete(id), 60_000);
    };
  }, [enabled, id]);
  useEffect(() => {
    const entry = watches.get(id);
    if (enabled && entry && stream) setReduced(entry.watch.update(stream, displaying, performance.now()));
  }, [enabled, id, stream, displaying]);
  return enabled && reduced;
}
