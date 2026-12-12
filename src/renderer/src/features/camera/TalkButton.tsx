import { Mic } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { execute } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { toast } from "~/components/ui/toast";
import { VoiceLevels } from "~/lib/voiceLevels";
import type { VoiceFormat } from "../../../../core/model";
import captureUrl from "./capture.js?url&no-inline";
import VoiceWorker from "./voice.worker?worker";

export type TalkProps = { camera: string; channel: RTCDataChannel };

export function TalkButton({ camera, channel }: TalkProps) {
  const [state, setState] = useState<"idle" | "opening" | "talking">("idle");
  const current = useRef<(() => void) | null>(null);
  const release = () => current.current?.();

  const press = async () => {
    if (current.current || channel.readyState !== "open") return;
    const params = { camera, viewer: channel.label.slice(5) };
    let mic: MediaStream | undefined;
    let context: AudioContext | undefined;
    let worker: Worker | undefined;
    const stop = () => {
      if (current.current !== stop) return;
      current.current = null;
      clearTimeout(limit);
      mic?.getTracks().forEach(t => t.stop());
      worker?.terminate();
      void context?.close();
      setState("idle");
      void execute("stream.talk.stop", params);
    };
    const fail = (detail: string) => {
      if (current.current !== stop) return;
      stop();
      toast.error("Couldn’t start Talk", { detail });
    };
    const send = (bytes: Uint8Array<ArrayBuffer>) => {
      if (current.current !== stop || channel.readyState !== "open" || channel.bufferedAmount > 8192) return;
      channel.send(bytes);
      setState("talking");
    };
    const limit = setTimeout(stop, 30_000);
    current.current = stop;
    setState("opening");
    try {
      const result = await execute<VoiceFormat>("stream.talk.start", params);
      if (current.current !== stop) return;
      if (!result.ok) return fail(result.error.message);
      const { codec, rate } = result.result;
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      if (current.current !== stop) {
        mic.getTracks().forEach(t => t.stop());
        return;
      }
      mic.getTracks().forEach(t => t.addEventListener("ended", stop));
      context = new AudioContext({ sampleRate: rate });
      await context.audioWorklet.addModule(captureUrl);
      if (current.current !== stop) return;
      // Keep rumble out of the small speaker and the encoder's bit budget.
      const speech = context.createBiquadFilter();
      speech.type = "highpass";
      speech.frequency.value = 110;
      speech.Q.value = -3; // Web Audio uses dB for high-pass Q.
      context.createMediaStreamSource(mic).connect(speech);
      const levels = new VoiceLevels("talk", rate, 1);
      const capture = new AudioWorkletNode(context, "capture", {
        numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit",
        processorOptions: { samples: codec === "pcm" ? 160 : 1024 },
      });
      capture.onprocessorerror = () => fail("Microphone capture failed.");
      capture.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (current.current !== stop) return;
        levels.process([data]);
        if (codec === "pcm") {
          const pcm = Int16Array.from(data, x => Math.round(x * 32767));
          send(new Uint8Array(pcm.buffer));
        } else {
          worker?.postMessage(data, [data.buffer]);
        }
      };
      if (codec === "pcm") {
        speech.connect(capture);
      } else {
        worker = new VoiceWorker();
        const encoderFailed = () => fail("Couldn’t encode microphone audio.");
        worker.onerror = encoderFailed;
        worker.onmessage = ({ data }) => {
          if (current.current !== stop) return;
          if (data === "ready") speech.connect(capture);
          else if (data instanceof Uint8Array) send(data.slice());
          else encoderFailed();
        };
        worker.postMessage(rate);
      }
      await context.resume();
    } catch {
      fail("Check microphone access and try again.");
    }
  };

  useEffect(() => {
    const failed = () => {
      if (current.current) toast.error("The camera stopped accepting audio.");
      release();
    };
    window.addEventListener("blur", release);
    window.addEventListener("pagehide", release);
    document.addEventListener("visibilitychange", release);
    channel.addEventListener("message", failed);
    channel.addEventListener("close", release);
    return () => {
      release();
      window.removeEventListener("blur", release);
      window.removeEventListener("pagehide", release);
      document.removeEventListener("visibilitychange", release);
      channel.removeEventListener("message", failed);
      channel.removeEventListener("close", release);
    };
  }, [camera, channel]);

  return (
    <Button variant="outline" size="tool" className="touch-none select-none" aria-label="Hold to talk" aria-pressed={state === "talking"}
      title="Hold to talk, or focus and hold Space"
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        void press();
      }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onBlur={release}
      onKeyDown={e => {
        if (e.key !== " ") return;
        e.preventDefault();
        if (!e.repeat) void press();
      }}
      onKeyUp={e => { if (e.key === " ") release(); }}
    >
      <Mic />{state === "opening" ? "Starting…" : state === "talking" ? "Talking" : "Talk"}
    </Button>
  );
}
