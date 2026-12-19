import { beforeAll, describe, expect, it } from "vitest";
import { DEMO_IDS } from "../../src/core/demo";
import { buildApp, enabled, openApp, panel } from "./settings-app";

const cycles = 100;
const wall = '[data-wall-grid] [data-rtc="live"] video';
const detail = '[data-slot="camera-video-column"] [data-rtc="live"] video';
const back = 'header [aria-label="Go back"]';

describe.skipIf(!enabled || process.platform !== "linux")("playback endurance", () => {
  beforeAll(buildApp, 120_000);

  it("recovers a stalled player early without restarting the source", async () => {
    await openApp(null, async (evaluate, starts) => {
      const { open, until } = panel(evaluate);
      await open("Driveway");
      const rows = 'Object.fromEntries(Array.from(document.querySelectorAll("[data-playback] dt"), dt => [dt.textContent, dt.nextElementSibling.textContent]))';
      await until(`(() => {
        const stats = ${rows};
        return parseInt(stats.Displayed) > 0 && parseInt(stats["First picture"]) >= 0 &&
          Number(stats["Player packets lost"]) >= 0 && Number(stats["Frames dropped"]) >= 0;
      })()`);
      await evaluate(`window.frozen = document.querySelector('${detail}'); window.frozen.pause()`);
      const before = await starts();
      const started = performance.now();
      await until('window.frozen.closest("[data-rtc]").dataset.rtc === "reconnecting"');
      await until(`!!document.querySelector('${detail}') && !window.frozen.paused && ${rows}["Player reconnects"] === "1"`);
      const elapsed = Math.round(performance.now() - started);
      console.info("Local recovery including warning and counter refresh (ms)", elapsed);
      expect(elapsed).toBeLessThan(12_000);
      expect(await starts()).toEqual(before);
    });
  }, 50_000);

  it("keeps HD on a short return and eventually switches a small tile to SD", async () => {
    await openApp(null, async evaluate => {
      const { until, click, open } = panel(evaluate);
      const tile = `document.querySelector('${wall}[data-camera-video="${DEMO_IDS.nursery}"]')`;
      await until(`${tile}?.clientWidth < 480`);
      await open("Nursery");
      await until(`document.querySelector('${detail}')?.videoHeight >= 720`);
      await click(back);
      await until(`${tile}?.videoHeight >= 720`);
      await new Promise(resolve => setTimeout(resolve, 3000));
      expect(await evaluate(`${tile}?.videoHeight`)).toBeGreaterThanOrEqual(720);
      await until(`${tile}?.videoHeight > 0 && ${tile}.videoHeight < 720`);
      await open("Nursery");
      await until(`document.querySelector('${detail}')?.videoHeight >= 720`);
    });
  }, 60_000);

  it("keeps one viewer per camera and bounds retained memory across 100 wall returns", async () => {
    await openApp(null, async (evaluate, _starts, memory) => {
      const { click, until } = panel(evaluate);
      await until(`document.querySelectorAll('${wall}').length >= 3`);
      const ids = await evaluate(`Array.from(document.querySelectorAll('${wall}'), v => v.dataset.cameraVideo)`) as string[];
      const ready = `${JSON.stringify(ids)}.every(id => [...document.querySelectorAll('${wall}')].some(v =>
        v.dataset.cameraVideo === id && v.getVideoPlaybackQuality().totalVideoFrames >= 3))`;
      const single = `window.cam.execute("stream.status").then(r => r.ok &&
        r.result.every(s => s.viewers <= 1) && ${JSON.stringify(ids)}.every(id =>
          r.result.some(s => s.camera === id && s.viewers === 1)))`;
      let baseline: Awaited<ReturnType<typeof memory>> | undefined;
      for (let n = 1; n <= cycles; n++) {
        const id = ids[n % ids.length]!;
        await click(`[data-wall-grid] [data-camera="${id}"] [aria-label="Open"]`);
        await until(`document.querySelector('${detail}')?.dataset.cameraVideo === ${JSON.stringify(id)}`);
        if (n % 5 === 0) {
          const next = ids[(n + 1) % ids.length]!;
          await evaluate(`location.hash = ${JSON.stringify("#/camera/" + encodeURIComponent(next))}`);
          await until(`document.querySelector('${detail}')?.dataset.cameraVideo === ${JSON.stringify(next)}`);
          await click(back);
          await until(`document.querySelector('${detail}')?.dataset.cameraVideo === ${JSON.stringify(id)}`);
        }
        await click(back);
        await until(ready);
        if (n === 10 || n % 25 === 0) {
          await until(single);
          const sample = await memory();
          baseline ??= sample;
          console.info("Wall returns", n, "renderer after GC", sample);
          expect(sample.heap - baseline.heap).toBeLessThan(12 * 1024 * 1024);
          expect(sample.nodes - baseline.nodes).toBeLessThan(2000);
          expect(sample.listeners - baseline.listeners).toBeLessThan(500);
        }
      }
    });
  }, 240_000);
});
