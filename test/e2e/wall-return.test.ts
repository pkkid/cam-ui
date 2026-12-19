import { beforeAll, describe, expect, it } from "vitest";
import { buildApp, enabled, openApp, panel } from "./settings-app";

describe.skipIf(!enabled || process.platform !== "linux")("wall player lifetime", () => {
  beforeAll(buildApp, 120_000);

  it("reuses playing streams across Camera and releases the other viewers after the grace period", async () => {
    await openApp(null, async evaluate => {
      const { until, click } = panel(evaluate);
      const tiles = '[data-wall-grid] [data-rtc="live"] video';
      await until(`document.querySelectorAll('${tiles}').length >= 3`);
      await evaluate(`{
        window.wallStreams = new Map([...document.querySelectorAll('${tiles}')].map(v => [v.dataset.cameraVideo, v.srcObject]));
        window.selectedId = window.wallStreams.keys().next().value;
      }`);
      const open = async () => {
        await evaluate(`[...document.querySelectorAll('[data-wall-grid] [data-camera]')].find(t =>
          t.dataset.camera === window.selectedId).querySelector('[aria-label="Open"]').click()`);
        await until(`document.querySelector('[data-slot="camera-video-column"] [data-rtc="live"] video')?.srcObject === window.wallStreams.get(window.selectedId)`);
      };
      await open();
      await new Promise(resolve => setTimeout(resolve, 37_000));
      const started = performance.now();
      await click('header [aria-label="Go back"]');
      await until(`[...window.wallStreams].every(([id, stream]) =>
        [...document.querySelectorAll('${tiles}')].some(v => v.dataset.cameraVideo === id &&
          v.srcObject === stream && v.getVideoPlaybackQuality().totalVideoFrames >= 3))`);
      const elapsed = Math.round(performance.now() - started);
      console.info(`Wall return to three decoded frames on every retained player: ${elapsed} ms`);
      expect(elapsed).toBeLessThan(3000);
      await open();
      const viewers = () => evaluate(`window.cam.execute("stream.status").then(r => r.result
        .filter(s => window.wallStreams.has(s.camera)).map(s => [s.camera === window.selectedId, s.viewers]))`);
      expect(await viewers()).toContainEqual([false, 1]);
      await new Promise(resolve => setTimeout(resolve, 46_000));
      await until(`window.cam.execute("stream.status").then(r => r.result
        .filter(s => window.wallStreams.has(s.camera)).every(s => s.viewers === (s.camera === window.selectedId ? 1 : 0)))`);
      expect(await viewers()).toContainEqual([true, 1]);
      await click('header [aria-label="Go back"]');
      await until(`[...window.wallStreams].every(([id, stream]) =>
        [...document.querySelectorAll('${tiles}')].some(v => v.dataset.cameraVideo === id &&
          (v.srcObject === stream) === (id === window.selectedId) && v.getVideoPlaybackQuality().totalVideoFrames >= 3))`);
    });
  }, 125_000);
});
