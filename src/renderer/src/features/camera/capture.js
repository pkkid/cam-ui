// AudioWorklet. Its AudioContext runs at the speaker sample rate. No local playback.
class Capture extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.frame = new Float32Array(processorOptions.samples);
    this.used = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (input) for (const sample of input) {
      this.frame[this.used++] = sample;
      if (this.used === this.frame.length) {
        this.port.postMessage(this.frame);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor("capture", Capture);
