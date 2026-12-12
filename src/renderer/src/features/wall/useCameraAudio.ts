import { useEffect, useRef } from "react";
import { toast } from "~/components/ui/toast";
import { VoiceLevels } from "~/lib/voiceLevels";

// streamd/listen.go delivers original frames. The producer removes ADTS,
// so supply AudioSpecificConfig for raw AAC-LC.
const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];
const codecs = ["", "", "mp4a.40.2", "opus", "ulaw", "alaw"];

function decoderConfig(format: number, rate: number, channels: number): AudioDecoderConfig | undefined {
  const codec = codecs[format];
  if (!codec) return;
  const config: AudioDecoderConfig = { codec, sampleRate: rate, numberOfChannels: channels };
  if (format === 2) {
    const index = rates.indexOf(rate);
    if (index === -1) return;
    const bits = (2 << 11) | (index << 7) | (channels << 3);
    config.description = new Uint8Array([bits >> 8, bits & 255]);
  }
  return config;
}

export function useCameraAudio(channel: RTCDataChannel | null, enabled: boolean, volume: number) {
  const gain = useRef<GainNode | null>(null);
  const level = useRef(volume);
  useEffect(() => {
    level.current = volume;
    const output = gain.current;
    if (output) output.gain.setTargetAtTime(volume, output.context.currentTime, 0.01);
  }, [volume]);
  useEffect(() => {
    if (!enabled) return;
    const timeout = setTimeout(() => toast.error("No audio received from this camera."), 6000);
    if (!channel || channel.readyState !== "open") return () => clearTimeout(timeout);

    const context = new AudioContext();
    const output = context.createGain();
    gain.current = output;
    output.gain.value = level.current;
    output.connect(context.destination);
    void context.resume();
    let closed = false;
    let next = 0;
    let decoder: AudioDecoder | undefined;
    let previous = 0;
    let levels: VoiceLevels | undefined;
    function play(buffer: AudioBuffer) {
      if (closed || context.state !== "running") return;
      clearTimeout(timeout);
      const now = context.currentTime;
      if (next > now + 0.4) return;
      if (next <= now) next = now + 0.06;
      const { numberOfChannels, sampleRate } = buffer;
      if (levels?.rate !== sampleRate || levels.channels !== numberOfChannels) {
        levels = new VoiceLevels("listen", sampleRate, numberOfChannels);
      }
      levels.process(Array.from({ length: numberOfChannels }, (_, i) => buffer.getChannelData(i)));
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(output);
      source.start(next);
      next += buffer.duration;
    }
    function decoded(data: AudioData) {
      try {
        if (closed) return;
        const buffer = context.createBuffer(data.numberOfChannels, data.numberOfFrames, data.sampleRate);
        for (let i = 0; i < data.numberOfChannels; i++) {
          data.copyTo(buffer.getChannelData(i), { planeIndex: i, format: "f32-planar" });
        }
        play(buffer);
      } finally {
        data.close();
      }
    }
    function receive({ data }: MessageEvent<ArrayBuffer>) {
      if (closed || !(data instanceof ArrayBuffer) || data.byteLength <= 4) return;
      const packet = new DataView(data);
      const format = packet.getUint8(0);
      const channels = packet.getUint8(1);
      const rate = packet.getUint16(2);
      if (channels < 1 || channels > 2 || rate < 8000 || rate > 48000) return;
      if (format === 1) {
        const frames = (data.byteLength - 4) / (channels * 2);
        if (!Number.isInteger(frames)) return;
        const buffer = context.createBuffer(channels, frames, rate);
        for (let i = 0; i < channels; i++) {
          const plane = buffer.getChannelData(i);
          for (let j = 0; j < frames; j++) plane[j] = packet.getInt16(4 + (j * channels + i) * 2, true) / 32768;
        }
        return play(buffer);
      }
      const header = packet.getUint32(0);
      if (previous !== header) {
        const config = decoderConfig(format, rate, channels);
        if (!config) return;
        if (decoder?.state === "configured") decoder.close();
        decoder = new AudioDecoder({ output: decoded, error: () => { previous = 0; } });
        decoder.configure(config);
        previous = header;
      }
      if (decoder?.state === "configured" && decoder.decodeQueueSize < 12) {
        decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: Math.round(performance.now() * 1000), data: new Uint8Array(data, 4) }));
      }
    }
    channel.addEventListener("message", receive);
    channel.send("on");
    return () => {
      closed = true;
      clearTimeout(timeout);
      channel.removeEventListener("message", receive);
      if (channel.readyState === "open") channel.send("off");
      if (decoder?.state === "configured") decoder.close();
      gain.current = null;
      void context.close();
    };
  }, [enabled, channel]);
}
