import { beforeAll, describe, expect, it, vi } from "vitest";
import { DEMO_IDS } from "../../src/core/demo";
import { SETTINGS_MAC, settingsFixtures } from "../fake-wyze/fixtures";
import { PATHS, startFakeWyze } from "../fake-wyze/server";
import { buildApp, enabled, openApp, panel, wait, type Evaluate } from "./settings-app";

// Wait for *new* frames at each checkpoint. A retained picture or a replacement
// viewer with the same camera id cannot satisfy this check.
async function listen(evaluate: Evaluate) {
  const { until, click } = panel(evaluate);
  await until(`!!document.querySelector('[aria-label="Unmute"]:enabled')`);
  await click('[aria-label="Unmute"]');
  await until(`!!document.querySelector('[aria-label="Mute"]')`);
  await evaluate(`{
    const video = document.querySelector("video[data-camera-video]");
    const stream = video.srcObject;
    const slider = document.querySelector('[aria-label="Volume"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, "37");
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    const frames = () => video.getVideoPlaybackQuality().totalVideoFrames;
    window.stillListening = before => video.isConnected && video.srcObject === stream &&
      !!stream && !video.muted && !video.paused && frames() >= before + 3 &&
      document.querySelector('[aria-label="Volume"]')?.value === "37" &&
      !!document.querySelector('[aria-label="Mute"]');
    window.decodedFrames = frames;
  }`);
  return async () => until(`window.stillListening(${await evaluate("window.decodedFrames()")})`);
}

const pages = {
  detection: '[aria-label="Motion sensitivity"]',
  zone: '[data-video-overlay] [aria-label="Row 1, column 1"]',
  rules: '[aria-label="Notify about Person"]',
  alerts: '[aria-label="Manage notifications"]',
  storage: '[aria-label="Refresh card status"]',
  lights: '[aria-label="Brightness"]',
  pan: '[aria-label="Pan Scan"]',
  image: '[aria-label^="Night vision for"]',
  doorbell: '[aria-label="Ring notifications"]',
  advanced: '[aria-label="Video quality"]',
  device: '#local-camera-name',
};

const profiles = [
  ["Driveway", "detection zone rules alerts storage lights image advanced device"],
  ["Nursery", "detection zone rules alerts storage pan image advanced device"],
  ["Front door", "detection zone rules alerts image doorbell advanced device"],
  ["Backyard", "detection rules alerts storage lights image advanced device"],
] as const;

describe.skipIf(!enabled || process.platform !== "linux")("settings during playback", () => {
  beforeAll(buildApp, 120_000);

  it("visits the offered destinations, edits and discards a zone, releases Talk and returns to playing tiles", async () => {
    await openApp(null, async (evaluate, starts) => {
      const { open, click, until, confirm } = panel(evaluate);
      const back = 'header [aria-label="Go back"]';
      for (const [name, destinations] of profiles) {
        await open(name);
        const playing = await listen(evaluate);
        const before = await starts();
        expect(before).toContain(await evaluate('document.querySelector("video[data-camera-video]").dataset.cameraVideo'));
        expect(await evaluate(`Array.from(document.querySelectorAll("[data-category]"), b => b.dataset.category)`), name)
          .toEqual(destinations.split(" "));
        for (const id of destinations.split(" ") as (keyof typeof pages)[]) {
          await click(`[data-category="${id}"]`);
          await until(`document.querySelectorAll('${pages[id]}').length === 1`);
          if (name === "Nursery" && id === "zone") {
            await evaluate(`{
              const cell = document.querySelector('${pages.zone}');
              cell.focus();
              for (const key of ["ArrowRight", " "]) document.activeElement.dispatchEvent(
                new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
            }`);
            const selected = '[aria-label="Row 1, column 2"][aria-pressed="true"]';
            await until(`!!document.querySelector('${selected}')`);
            await click(back);
            await confirm("Cancel");
            await until(`!!document.querySelector('${selected}')`);
            await playing();
            await click(back);
            await confirm("Discard changes");
          } else {
            if (name === "Nursery" && id === "image") {
              await click('[aria-label="Record sound for Nursery"]');
              await confirm("Stop recording sound");
              await until(`!!document.querySelector('[aria-label="Record sound for Nursery"][aria-checked="false"]')`);
              await checkTalkRelease(evaluate);
            }
            await playing();
            await click(back);
          }
          await until(`!!document.querySelector('[data-category="${id}"]')?.offsetHeight`);
        }
        await playing();
        expect(await starts(), name).toEqual(before);
      }
      await evaluate('location.hash = "#/"');
      for (const camera of [DEMO_IDS.nursery, DEMO_IDS.frontDoor]) {
        const video = `document.querySelector('video[data-camera-video="${camera}"]')`;
        await until(`!!${video}?.videoWidth`);
        const frames = `${video}.getVideoPlaybackQuality().totalVideoFrames`;
        await until(`${frames} >= ${await evaluate(frames)} + 3`);
      }
    });
  }, 90_000);

  it("keeps listening through a missing property and a held retry without polling or restarting a producer", async () => {
    const fake = await startFakeWyze(settingsFixtures());
    const { v4 } = SETTINGS_MAC;
    try {
      fake.settings.change(v4, { P1: null });
      await openApp(fake.origin, async (evaluate, starts) => {
        const { open, click, until, read } = panel(evaluate);
        await open("Hallway");
        const playing = await listen(evaluate);
        await click('[data-category="alerts"]');
        const retry = '[aria-label="Retry Notifications"]:enabled';
        await until(`!!document.querySelector('${retry}')`);
        await playing();
        const before = await starts();
        expect(before.length).toBeGreaterThan(0);
        const reads = fake.count(PATHS.deviceInfo);
        fake.settings.change(v4, { P1: "1" });
        const hold = fake.settings.holdNext(v4);
        try {
          await click(retry);
          await vi.waitFor(() => expect(fake.count(PATHS.deviceInfo)).toBe(reads + 1), wait);
          await playing();
          await click('header [aria-label="Go back"]');
          await playing();
        } finally {
          hold.release();
        }
        await read(true);
        await playing();
        expect(fake.count(PATHS.deviceInfo)).toBe(reads + 1);
        expect(fake.count(PATHS.setProperty)).toBe(0);
        expect(await starts()).toEqual(before);
      });
    } finally {
      await fake.close();
    }
  }, 60_000);
});

async function checkTalkRelease(evaluate: Evaluate) {
  const { until } = panel(evaluate);
  const talk = 'document.querySelector(\'[aria-label="Hold to talk"]\')';
  await until(`!!${talk}`);
  await evaluate(`{
    const context = new AudioContext();
    const mic = context.createMediaStreamDestination();
    navigator.mediaDevices.getUserMedia = async () => mic.stream;
    window.track = mic.stream.getAudioTracks()[0];
    window.closeMic = () => context.close();
    ${talk}.focus();
    ${talk}.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  }`);
  await until(`${talk}.ariaPressed === "true" && window.track.readyState === "live"`);
  expect(await evaluate(`document.activeElement === ${talk}`)).toBe(true);
  // An offscreen window has no OS focus to lose. Dispatch its blur event
  // without a keyup so only the loss-of-focus handler can release the mic.
  await evaluate('window.dispatchEvent(new Event("blur"))');
  await until(`${talk}.ariaPressed === "false" && window.track.readyState === "ended"`);
  await evaluate("window.closeMic()");
}
