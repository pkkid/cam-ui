// One instance per Talk hold or unmuted listener. Keep 5 ms of lookahead
// so a loud consonant can reduce gain before its peak, without clipping
// the first cycle. Both channels follow the same gain across packet edges.
export class VoiceLevels {
  private readonly boost: number;
  private readonly ceiling: number;
  private readonly size: number;
  private readonly delay: Float32Array[];
  private gain: number;
  private step = 0;
  private index = 0;
  private peak = 0;
  private bound: number;

  constructor(mode: "talk" | "listen", readonly rate: number, readonly channels: number) {
    this.boost = mode === "talk" ? 1 : 4;
    this.ceiling = mode === "talk" ? 0.63 : 0.89;
    this.size = Math.round(rate * 0.0025);
    this.delay = Array.from({ length: channels }, () => new Float32Array(this.size * 2));
    this.gain = this.bound = this.boost;
  }

  process(planes: Float32Array[]) {
    for (let i = 0; i < planes[0]!.length; i++) {
      for (let c = 0; c < planes.length; c++) {
        const plane = planes[c]!;
        const delay = this.delay[c]!;
        const sample = Number.isFinite(plane[i]) ? plane[i]! : 0;
        this.peak = Math.max(this.peak, Math.abs(sample));
        plane[i] = delay[this.index]! * this.gain;
        delay[this.index] = sample;
      }
      this.gain += this.step;
      this.index = (this.index + 1) % (2 * this.size);
      if (this.index % this.size === 0) {
        // Ramp through the older block. Both ends must be safe for that
        // block, and the end must also be safe for the next one. Recover
        // slowly (~300 ms) to avoid pumping between syllables.
        const next = Math.min(this.boost, this.ceiling / this.peak);
        const target = Math.min(this.bound, next, this.gain + (this.boost - this.gain) / 120);
        this.step = (target - this.gain) / this.size;
        this.bound = next;
        this.peak = 0;
      }
    }
  }
}
