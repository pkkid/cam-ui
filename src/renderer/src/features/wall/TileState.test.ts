/**
 * The wall tile's offline state (TileState) over the demo backend: Retry,
 * and Try Wyze cloud with the same hidden cases as the Camera view's control
 * bar (both read `look.tryPath`). Components render to static markup in
 * node; the click's command runs through `engine.execute` behind a stubbed
 * `window.cam`.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { demoEngine, runOk } from "../../../../core/commands/testkit";
import { DEMO_IDS } from "../../../../core/demo";
import type { Engine } from "../../../../core/engine";
import type { CameraView, StreamStatus } from "../../../../core/model";
import { resetRegistry } from "~/app/useCommand";
import { tryPathTitle } from "~/features/camera/ControlBar";
import { retryingLook, type TileLook, tileLook } from "./cameraState";
import { recentFrameRemaining } from "./CameraVideo";
import { ConnectionProgress, TileState, tryPath } from "./TileState";

const NOW = Date.now();

async function load(engine: Engine, id: string): Promise<{ camera: CameraView; stream: StreamStatus | undefined }> {
  const camera = await runOk<CameraView>("camera.get", { camera: id }, engine);
  const streams = await runOk<StreamStatus[]>("stream.status", { camera: id }, engine);
  return { camera, stream: streams.find((s) => s.camera === camera.id) };
}

const tile = (look: TileLook, retrying = false) => renderToStaticMarkup(createElement(TileState, { look, width: 640, onRetry: () => {}, retrying }));

afterEach(() => vi.unstubAllGlobals());

describe("connection progress", () => {
  it("measures 30 seconds from the last picture, even across retries", () => {
    expect(recentFrameRemaining(null, NOW)).toBe(0);
    expect(recentFrameRemaining(NOW, NOW + 3_000)).toBe(27_000);
    expect(recentFrameRemaining(NOW, NOW + 29_999)).toBe(1);
    expect(recentFrameRemaining(NOW, NOW + 30_000)).toBe(0);
    expect(recentFrameRemaining(NOW, NOW + 60_000)).toBe(0);
  });

  it("shows numbered stages on startup and one steady message over a stale frame", () => {
    const render = (stage: 1 | 2 | 3 | null) => renderToStaticMarkup(createElement(ConnectionProgress, { overlay: "Connecting…", stage }));
    for (const stage of [1, 2, 3] as const) {
      const html = render(stage);
      expect(html).toContain(stage + "/3");
      expect(html).toContain(["Connecting", "Opening stream", "Waiting for video"][stage - 1]);
    }
    expect(render(null)).toContain("Reconnecting…");
    expect(render(null)).not.toContain("/3");
  });
});

describe("Try Wyze cloud on the tile", () => {
  it("shows beside Retry on an offline camera that offers the cloud path (demo Garage)", async () => {
    const { camera, stream } = await load(demoEngine(), DEMO_IDS.garage);
    const look = tileLook(camera, stream, NOW);
    expect(look.action).toBe("retry");
    const out = tile(look);
    expect(out).toContain("Retry");
    expect(out).toContain("Try Wyze cloud");
    expect(out).toContain(`title="${tryPathTitle("webrtc")}"`);
  });

  it("is hidden without stream_path, without the cloud path offered, once pinned, already on it, live, and while Retry runs", async () => {
    const { camera, stream } = await load(demoEngine(), DEMO_IDS.garage);
    const looks: Record<string, TileLook> = {
      noStreamPath: tileLook({ ...camera, capabilities: camera.capabilities.filter((c) => c !== "stream_path") }, stream, NOW),
      notOffered: tileLook({ ...camera, path: { ...camera.path, offered: ["tutk"] } }, stream, NOW),
      pinned: tileLook({ ...camera, path: { ...camera.path, override: "webrtc" } }, stream, NOW),
      onCloud: tileLook(camera, stream && { ...stream, path: "webrtc" }, NOW),
      live: tileLook({ ...camera, state: "live" }, undefined, NOW),
      retryLook: retryingLook(tileLook(camera, stream, NOW), camera.displayName),
    };
    for (const [name, look] of Object.entries(looks)) expect(tile(look), name).not.toContain("Try ");
    // The wall passes `retrying` with the Connecting look; the button also goes on `retrying` alone.
    const offline = tileLook(camera, stream, NOW);
    expect(offline.tryPath).not.toBeNull();
    const out = tile(offline, true);
    expect(out).toContain("Retry");
    expect(out).not.toContain("Try ");
  });

  it("clicking pins the camera with stream.path.set, and the button goes", async () => {
    const engine = demoEngine();
    const sent: string[] = [];
    vi.stubGlobal("window", {
      cam: {
        execute: (id: string, params?: unknown) => {
          sent.push(id);
          return engine.execute(id, params);
        },
        commands: async () => engine.commands(),
      },
    });
    resetRegistry();
    const before = await load(engine, DEMO_IDS.garage);
    const offer = tileLook(before.camera, before.stream, NOW).tryPath;
    expect(offer).toEqual({ camera: DEMO_IDS.garage, path: "webrtc" });
    if (!offer) return;
    expect(await tryPath(offer.camera, offer.path)).toBe(true);
    expect(sent).toEqual(["stream.path.set"]);
    const after = await load(engine, DEMO_IDS.garage);
    expect(after.camera.path.override).toBe("webrtc");
    expect(tile(tileLook(after.camera, after.stream, NOW))).not.toContain("Try ");
  });
});
