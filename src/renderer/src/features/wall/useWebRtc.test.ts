import { afterEach, describe, expect, it, vi } from "vitest";

import { clearWarmPlayers, parkPlayer, takePlayer, type Player } from "./warmPlayers";
import { DecoderWatch, Playback } from "./playback";
import { tileLook } from "./cameraState";
import {
  afterFailure,
  DIAL_RETRY_MS,
  dialsOnViewer,
  frameHealth,
  HIDDEN_STOP_MS,
  playerWanted,
  playingQuality,
  qualityDelay,
  qualityFor,
  retryDelay,
  SMALL_TILE_PX,
  streamWanted,
  UNAVAILABLE_AFTER,
  withConnection,
} from "./useWebRtc";
import { demoEngine, runOk } from "../../../../core/commands/testkit";
import type { CameraView, StreamStatus } from "../../../../core/model";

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

  it("leaves a live or idle connection and every other state alone", () => {
    for (const rtc of ["live", "idle"] as const) expect(withConnection(live, rtc, "Front door")).toBe(live);
    expect(withConnection(live, "waiting", "Front door").look).toBe("connecting");
    expect(withConnection(live, "unavailable", "Front door")).toMatchObject({ look: "offline", action: "retry", picture: "none" });
    const off = tileLook({ ...camera, state: "off" }, undefined, 0);
    expect(withConnection(off, "connecting", "Front door")).toBe(off);
  });
});

describe("retryDelay", () => {
  it("backs off from 1s to at most 15s", () => {
    expect([0, 1, 2, 3, 4, 5, 10].map(retryDelay)).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });
});

describe("a lazy WebRTC-path camera's first viewer (dialsOnViewer, playerWanted, afterFailure)", () => {
  // The demo's streams, with the WebRTC-path camera closed as a lazy `kvs:` camera reports it (connecting, since null).
  const demo = async () => {
    const engine = demoEngine();
    const cameras = await runOk<CameraView[]>("camera.list", {}, engine);
    const streams = await runOk<StreamStatus[]>("stream.status", {}, engine);
    const live = (path: string) => {
      const s = streams.find((x) => x.path === path && x.state === "live");
      if (!s) throw new Error(`no live ${path} camera in the demo`);
      return { camera: cameras.find((c) => c.id === s.camera) as CameraView, stream: { ...s, state: "connecting" as const, since: null } };
    };
    return { webrtc: live("webrtc"), tutk: live("tutk") };
  };
  const wanted = (camera: CameraView, stream: StreamStatus, inView: boolean) =>
    playerWanted(tileLook(camera, stream, 0).picture, stream) && streamWanted({ live: true, inView, hiddenSince: null, now: 0, keepStreams: false });

  it("starts the player of a connecting camera on the WebRTC path, so its offer opens the dial", async () => {
    const { webrtc } = await demo();
    expect(tileLook(webrtc.camera, webrtc.stream, 0).picture).toBe("dim");
    expect(dialsOnViewer(webrtc.stream)).toBe(true);
    expect(dialsOnViewer({ ...webrtc.stream, since: "restart" })).toBe(false);
    expect(wanted(webrtc.camera, webrtc.stream, true)).toBe(true);
  });

  it("starts a closed LAN camera only for a visible viewer", async () => {
    const { tutk } = await demo();
    const stream = { ...tutk.stream, onDemand: true };
    expect(wanted(tutk.camera, stream, false)).toBe(false);
    expect(wanted(tutk.camera, stream, true)).toBe(true);
    expect(playerWanted("none", { ...stream, state: "off" })).toBe(false);
  });

  it("does not start the player of a connecting TUTK camera, which keeps its own connection", async () => {
    const { tutk } = await demo();
    expect(dialsOnViewer(tutk.stream)).toBe(false);
    expect(wanted(tutk.camera, tutk.stream, true)).toBe(false);
  });

  it("still plays any live camera, and never starts one that is offline or off on either path", () => {
    expect(playerWanted("live", { state: "live", path: "tutk" })).toBe(true);
    expect(playerWanted("live", undefined)).toBe(true);
    for (const state of ["offline", "off", "reconnecting", "unsupported"] as const) expect(playerWanted("none", { state, path: "webrtc" })).toBe(false);
  });

  it("keeps a still-dialing camera Connecting through refused offers (streamd's 503), retrying after 1s", () => {
    let attempt = 0;
    for (let i = 0; i < 10; i++) {
      const next = afterFailure({ wasLive: false, attempt, dialing: true });
      expect(next).toEqual({ state: "connecting", delay: DIAL_RETRY_MS, attempt: 0 });
      attempt = next.attempt;
    }
  });

  it("counts failures as before once the camera is no longer dialing: Unavailable after 3", () => {
    const states: string[] = [];
    let attempt = 0;
    for (let i = 0; i < UNAVAILABLE_AFTER; i++) {
      const next = afterFailure({ wasLive: false, attempt, dialing: false });
      states.push(next.state);
      attempt = next.attempt;
    }
    expect(states).toEqual(["connecting", "connecting", "unavailable"]);
    expect(afterFailure({ wasLive: true, attempt: 3, dialing: false })).toEqual({ state: "unavailable", delay: 8000, attempt: 4 });
    // A camera that played and is dialing again: Reconnecting, but the same quick, uncounted retry.
    expect(afterFailure({ wasLive: true, attempt: 3, dialing: true })).toEqual({ state: "reconnecting", delay: DIAL_RETRY_MS, attempt: 3 });
  });

  it("stops the player of a dialing camera whose tile is out of view", async () => {
    const { webrtc } = await demo();
    expect(wanted(webrtc.camera, webrtc.stream, false)).toBe(false);
  });
});

describe("visible video gaps", () => {
  it("warns early and leaves time for the existing decoder to recover", () => {
    expect(frameHealth(2999)).toBe("ok");
    expect(frameHealth(3000)).toBe("stalled");
    expect(frameHealth(11999)).toBe("stalled");
    expect(frameHealth(12000)).toBe("retry");
  });
});

describe("navigation between video views", () => {
  function setup() {
    vi.useFakeTimers();
    const play = vi.fn(() => Promise.resolve());
    vi.stubGlobal("document", { createElement: () => ({ play }) });
    const pc = { connectionState: "connected", close: vi.fn(), onconnectionstatechange: null as (() => void) | null };
    const player = { pc, media: { active: true } } as unknown as Player;
    return { pc, player, play };
  }

  afterEach(() => {
    clearWarmPlayers();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("does not let an old playback rejection or timer close a reused peer", async () => {
    const { pc, player, play } = setup();
    play.mockRejectedValueOnce(new Error("detached"));
    parkPlayer("a", player);
    vi.advanceTimersByTime(10_000);
    expect(takePlayer("a")).toBe(player);
    parkPlayer("a", player);
    await Promise.resolve();
    vi.advanceTimersByTime(44_999);
    expect(pc.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(pc.close).toHaveBeenCalledOnce();
    expect(takePlayer("a")).toBeUndefined();
  });

  it("releases disconnected peers and clears the pool on session exit", () => {
    const { pc, player } = setup();
    parkPlayer("a", player);
    pc.connectionState = "disconnected";
    pc.onconnectionstatechange?.();
    expect(pc.close).toHaveBeenCalledOnce();
    expect(takePlayer("a")).toBeUndefined();
    const other = setup();
    parkPlayer("b", other.player);
    clearWarmPlayers();
    expect(other.pc.close).toHaveBeenCalledOnce();
    expect(takePlayer("b")).toBeUndefined();
  });
});

describe("playback measurements", () => {
  it("tracks presentation separately from receipt and resets peer counters on retry", () => {
    const stats = new Playback(0);
    stats.attach(50);
    stats.present(200);
    stats.present(300);
    stats.tick(1050);
    expect(stats.fps).toBe(2);
    stats.update({ received: 12, lost: 1, dropped: 2 }, 1050);
    stats.update({ received: 12, lost: 1, dropped: 2 }, 2050);
    stats.tick(2050);
    expect(stats).toMatchObject({ first: 200, last: 300, fps: 0, receivedAt: 1050, reconnects: 0 });
    stats.attach(3050);
    stats.present(3100);
    expect(stats).toMatchObject({ first: 200, last: 3100, sample: null, receivedAt: null, reconnects: 1 });
  });

  it("leaves an outage or loss burst alone and detects a stuck local decoder", () => {
    const watch = new DecoderWatch();
    const tick = (received: number, lost: number, gap: number) => watch.update({ received, lost, dropped: 0 }, gap);
    expect(tick(10, 0, 3000)).toBe(false);
    expect(tick(10, 0, 4000)).toBe(false);
    expect(tick(12, 1, 5000)).toBe(false);
    expect(tick(15, 1, 6000)).toBe(false);
    expect(tick(18, 1, 7000)).toBe(true);
    watch.reset();
    expect(tick(20, 1, 3000)).toBe(false);
    expect(tick(22, 1, 4000)).toBe(false);
    expect(tick(24, 1, 100)).toBe(false);
    expect(watch.update(null, 5500)).toBe(false);
  });

  it("delays automatic downgrades while keeping HD upgrades responsive", () => {
    expect(qualityDelay("sd")).toBe(10_000);
    expect(qualityDelay("hd")).toBe(800);
  });
});
