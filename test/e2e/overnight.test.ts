import { beforeAll, describe, expect, it } from "vitest";
import { buildApp, openApp, panel } from "./settings-app";

const enabled = process.env.npm_lifecycle_event === "test:streaming:overnight";
const seconds = Number(process.env.CAM_UI_SOAK_SECONDS ?? 8 * 3600);
const wall = '[data-wall-grid] [data-rtc="live"] video';
const detail = '[data-slot="camera-video-column"] [data-rtc="live"] video';
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe.skipIf(!enabled)("unattended streaming", () => {
  beforeAll(() => {
    if (process.platform !== "linux") throw new Error("Headless streaming endurance requires Linux");
    if (!Number.isInteger(seconds) || seconds < 20 || seconds > 86400) throw new Error("Expected 20 to 86400 seconds");
    buildApp();
  }, 180_000);

  it("recovers and bounds memory across mixed outages and navigation", async () => {
    await openApp(null, async (evaluate, _starts, memory) => {
      expect(await evaluate('window.cam.execute("auth.status").then(r => r.ok && r.result.demo)')).toBe(true);
      const { until, click } = panel(evaluate);
      const cameras = await evaluate('window.cam.execute("camera.list").then(r => r.result.filter(c => c.on && c.online))') as { id: string; capabilities: string[] }[];
      const ids = cameras.map(c => c.id);
      const restartable = cameras.filter(c => c.capabilities.includes("restart")).map(c => c.id);
      expect(restartable.length).toBeGreaterThan(0);
      const ready = `${JSON.stringify(ids)}.every(id => [...document.querySelectorAll('${wall}')].some(v =>
        v.dataset.cameraVideo === id && v.videoWidth > 0 && v.getVideoPlaybackQuality().totalVideoFrames >= 3))`;
      await until(ready);
      // Sample the whole wall during the idle portions too. Never hold a DOM node or stream.
      await evaluate(`{
        const previous = new Map();
        window.maxGap = 0;
        window.wallTimer = setInterval(() => {
          if (!document.querySelector("[data-wall-grid]")) return previous.clear();
          const now = performance.now();
          for (const id of ${JSON.stringify(ids)}) {
            const video = [...document.querySelectorAll('${wall}')].find(v => v.dataset.cameraVideo === id);
            const count = video?.getVideoPlaybackQuality().totalVideoFrames;
            const last = previous.get(id);
            if (last) window.maxGap = Math.max(window.maxGap, now - last.time);
            if (!last || (count && count !== last.count)) previous.set(id, { count, time: now });
          }
        }, 500);
      }`);
      const player = `document.querySelector('${detail}')`;
      let seed = 58327;
      const random = () => (seed = Math.imul(seed, 16807) >>> 0) / 2 ** 32;
      const end = performance.now() + seconds * 1000;
      let baseline: Awaited<ReturnType<typeof memory>> | undefined;
      const counts = { network: 0, restart: 0, freeze: 0, navigation: 0 };
      let round = 0;
      do {
        const fault = round < 3 ? round : Math.floor(random() * 6);
        const pool = fault === 1 ? restartable : ids;
        const id = pool[Math.floor(random() * pool.length)]!;
        await click(`[data-wall-grid] [data-camera="${id}"] [aria-label="Open"]`);
        await until(`${player}?.dataset.cameraVideo === "${id}"`);
        if (fault === 0) {
          counts.network++;
          await evaluate(`window.oldMedia = ${player}.srcObject;
            window.oldMedia.getTracks().forEach(t => t.stop());
            window.dispatchEvent(new Event("offline"))`);
          await pause(100 + random() * 600);
          await evaluate('window.dispatchEvent(new Event("online"))');
          await until(`!!${player}?.srcObject && ${player}.srcObject !== window.oldMedia`);
          await evaluate('delete window.oldMedia');
        } else if (fault === 1) {
          counts.restart++;
          expect(await evaluate(`window.cam.execute("camera.restart", {camera:"${id}",confirm:true}).then(r => r.ok)`)).toBe(true);
          await until(`!${player}`);
          await until(`!!${player}`);
        } else if (fault === 2) {
          counts.freeze++;
          await evaluate(`${player}.pause()`);
          await until(`${player}?.paused === false`);
        } else counts.navigation++;
        const before = await evaluate(`${player}.getVideoPlaybackQuality().totalVideoFrames`);
        await until(`${player}?.getVideoPlaybackQuality().totalVideoFrames > ${before}`);
        await click('header [aria-label="Go back"]');
        await until(ready);
        await until(`window.cam.execute("stream.status").then(r => r.ok && r.result.every(s => s.viewers <= 1)
          && ${JSON.stringify(ids)}.every(id => r.result.some(s => s.camera === id && s.viewers === 1)))`);
        round++;
        if (!baseline || round % 10 === 0 || seconds < 120) {
          const sample = await memory();
          baseline ??= sample;
          console.info("Soak checkpoint", round, counts, sample);
          expect(sample.heap - baseline.heap).toBeLessThan(16 * 1024 * 1024);
          expect(sample.nodes - baseline.nodes).toBeLessThan(2500);
          expect(sample.listeners - baseline.listeners).toBeLessThan(600);
        }
        if (seconds >= 120) await pause(Math.max(0, Math.min(end - performance.now(), 5000 + random() * 55000)));
        expect(await evaluate("window.maxGap")).toBeLessThan(12_000);
      } while (performance.now() < end || round < 3);
      const maxWallGapMs = await evaluate("clearInterval(window.wallTimer); Math.round(window.maxGap)");
      console.info("Completed", round, counts, { maxWallGapMs });
    });
  }, seconds * 1000 + 150_000);
});
