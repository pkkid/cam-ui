import { describe, expect, it } from "vitest";

import { tileLook } from "./cameraState";
import { HIDDEN_STOP_MS, playingQuality, qualityFor, retryDelay, SMALL_TILE_PX, streamWanted, withConnection } from "./useWebRtc";
import type { CameraView } from "../../../../core/model";

describe("qualityFor (tile size to quality)", () => {
  it("gives tiles under about 480px the small-tile quality and larger ones HD", () => {
    expect(qualityFor(SMALL_TILE_PX - 1, undefined, "sd")).toBe("sd");
    expect(qualityFor(320, null, "sd")).toBe("sd");
    expect(qualityFor(SMALL_TILE_PX, undefined, "sd")).toBe("hd");
    expect(qualityFor(1200, undefined, "sd")).toBe("hd");
  });

  it("follows Settings' quality for small tiles", () => {
    expect(qualityFor(320, undefined, "hd")).toBe("hd");
  });

  it("lets a saved quality win at any size", () => {
    expect(qualityFor(320, "hd", "sd")).toBe("hd");
    expect(qualityFor(1200, "sd", "sd")).toBe("sd");
  });

  it("reads the playing quality from the stream height", () => {
    expect(playingQuality(720)).toBe("hd");
    expect(playingQuality(1080)).toBe("hd");
    expect(playingQuality(360)).toBe("sd");
    expect(playingQuality(null)).toBeNull();
  });
});

describe("streamWanted (the visibility stop)", () => {
  const base = { live: true, inView: true, hiddenSince: null, now: 1_000_000, keepStreams: false };

  it("streams a live camera in view while the window shows", () => {
    expect(streamWanted(base)).toBe(true);
  });

  it("stops a tile scrolled out of view, and a camera that is not live", () => {
    expect(streamWanted({ ...base, inView: false })).toBe(false);
    expect(streamWanted({ ...base, live: false })).toBe(false);
  });

  it("keeps streaming in a hidden window for 30s, then stops", () => {
    expect(streamWanted({ ...base, hiddenSince: base.now - 1 })).toBe(true);
    expect(streamWanted({ ...base, hiddenSince: base.now - HIDDEN_STOP_MS + 1 })).toBe(true);
    expect(streamWanted({ ...base, hiddenSince: base.now - HIDDEN_STOP_MS })).toBe(false);
  });

  it("never stops for a hidden window when Settings keeps streams running", () => {
    expect(streamWanted({ ...base, hiddenSince: base.now - 10 * HIDDEN_STOP_MS, keepStreams: true })).toBe(true);
    expect(streamWanted({ ...base, inView: false, keepStreams: true })).toBe(false);
  });
});

describe("withConnection", () => {
  const camera = { id: "c1", displayName: "Front door", state: "live", thumbnailAt: null, modelName: "Cam v3" } as unknown as CameraView;
  const live = tileLook(camera, undefined, 0);

  it("shows Connecting, then Reconnecting, over a live camera's dimmed picture", () => {
    expect(withConnection(live, "connecting", "Front door")).toMatchObject({ look: "connecting", picture: "dim", overlay: "Connecting…", label: "Front door, connecting" });
    expect(withConnection(live, "reconnecting", "Front door")).toMatchObject({ look: "reconnecting", picture: "dim", overlay: "Reconnecting…" });
  });

  it("leaves a live, idle or unavailable connection and every other state alone", () => {
    for (const rtc of ["live", "idle", "unavailable"] as const) expect(withConnection(live, rtc, "Front door")).toBe(live);
    const off = tileLook({ ...camera, state: "off" }, undefined, 0);
    expect(withConnection(off, "connecting", "Front door")).toBe(off);
  });
});

describe("retryDelay", () => {
  it("backs off from 1s to at most 15s", () => {
    expect([0, 1, 2, 3, 4, 5, 10].map(retryDelay)).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });
});
