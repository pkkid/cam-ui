import { describe, expect, it } from "vitest";
import { VoiceLevels } from "./voiceLevels";

function peak(samples: Float32Array) {
  return samples.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
}

describe("voice levels", () => {
  it("raises a quiet voice by 12 dB without changing pitch or stereo balance", () => {
    const levels = new VoiceLevels("listen", 16000, 2);
    const input = Float32Array.from({ length: 4096 }, (_, i) =>
      0.03 * (Math.sin(i * 0.07) + Math.sin(i * 0.14)) * Math.sin(i * 0.001));
    const left = input.slice();
    const right = input.map(v => -v / 2);
    levels.process([left, right]);
    expect(left.slice(0, 80)).toEqual(new Float32Array(80));
    expect(left.slice(80)).toEqual(input.slice(0, -80).map(v => 4 * v));
    expect(right.slice(80)).toEqual(left.slice(80).map(v => -v / 2));
  });

  it.each([8000, 16000, 44100, 48000])("protects against sudden loud sounds at %i Hz and recovers", rate => {
    const levels = new VoiceLevels("listen", rate, 2);
    const left = new Float32Array(rate * 2).fill(0.04);
    const right = new Float32Array(left.length);
    right[501] = 1;
    right[502] = -1;
    levels.process([left, right]);
    expect(peak(right)).toBeCloseTo(0.89);
    const delay = 2 * Math.round(rate * 0.0025);
    expect(left[501 + delay]).toBeCloseTo(0.04 * 0.89);
    expect(left[501 + delay + Math.floor(rate / 10)]).toBeLessThan(0.1);
    expect(left.at(-1)).toBeCloseTo(0.16);
  });

  it("leaves microphone headroom without introducing packet-edge jumps", () => {
    const voice = Float32Array.from({ length: 160 * 1024 }, (_, i) =>
      (0.55 + 0.45 * Math.sin(i * 0.002)) * Math.sin(i * 0.12));
    const render = (size: number) => {
      const levels = new VoiceLevels("talk", 16000, 1);
      const samples = voice.slice();
      for (let i = 0; i < samples.length; i += size) levels.process([samples.subarray(i, i + size)]);
      return samples;
    };
    const pcm = render(160);
    expect(peak(pcm)).toBeCloseTo(0.63);
    expect(pcm.every((v, i) => i === 0 || Math.abs(v - pcm[i - 1]!) < 0.13)).toBe(true);
    const aac = render(1024);
    expect(pcm.every((v, i) => v === aac[i])).toBe(true);
  });

  it("keeps silence silent and starts each hold with an empty delay line", () => {
    new VoiceLevels("talk", 16000, 1).process([new Float32Array(160).fill(1)]);
    const samples = new Float32Array(160);
    samples[0] = NaN;
    new VoiceLevels("talk", 16000, 1).process([samples]);
    expect(peak(samples)).toBe(0);
  });
});
