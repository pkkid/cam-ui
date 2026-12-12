// The AAC encoder lives only for this hold, off the UI and audio threads.
import createEncoder from "@audio/encode-aac";

self.onmessage = async ({ data: rate }: MessageEvent<number>) => {
  try {
    const encoder = await createEncoder({ sampleRate: rate, channels: 1, bitrate: 32 });
    self.onmessage = async ({ data }: MessageEvent<Float32Array>) => {
      try {
        const bytes = await encoder.encode([data]);
        // WebCodecs may drain several complete ADTS frames at once.
        for (let i = 0; i < bytes.length;) {
          const length = ((bytes[i + 3]! & 3) << 11) | (bytes[i + 4]! << 3) | (bytes[i + 5]! >> 5);
          if (length < 7 || i + length > bytes.length) throw new Error();
          self.postMessage(bytes.slice(i, i + length));
          i += length;
        }
      } catch {
        self.postMessage(null);
      }
    };
    self.postMessage("ready");
  } catch {
    self.postMessage(null);
  }
};
