/**
 * A wall tile's live video (docs/ux/pages/wall.md, Tile and Performance):
 * one `RTCPeerConnection` per playing tile, its SDP sent through
 * `stream.connect`, so the renderer never sees the stream server's port or
 * token (docs/architecture/stream-server.md). The answer carries every
 * candidate (127.0.0.1 host candidates, no trickle, no STUN or TURN).
 *
 * The rules, pure and tested in node:
 *
 * - `qualityFor`: the camera's saved quality (`stream.quality.set`) when
 *   there is one; else tiles under about 480px wide get the small-tile
 *   quality from Settings (SD by default), larger ones HD.
 * - `streamWanted`: a tile streams while its camera is live, the tile is in
 *   view, and the window has not been hidden for 30s (unless Settings keeps
 *   streams running in the background). A stopped tile keeps its last frame.
 * - `withConnection`: a live camera whose connection is still coming up, or
 *   has dropped, shows progress. CameraVideo decides when to dim the frame.
 * - `retryDelay`: retry after 1s and 2s, then offer Retry.
 * - `dialsOnViewer`: an on-demand camera that reports `connecting`
 *   opens its camera leg only when a viewer's offer arrives, so its player
 *   starts while it is connecting on either path.
 * - `afterFailure`: while such a camera is still dialing, a refused offer
 *   (streamd answers 503 after holding it 10s) is a wait, not a failure: it
 *   stays Connecting and offers again after 1s, joining the same dial, for
 *   up to 25s, then counts towards Unavailable.
 */
import { type RefObject, useCallback, useContext, useEffect, useRef, useState } from "react";

import { execute, invalidate } from "~/app/useCommand";
import type { CameraId, Quality, StreamStatus } from "../../../../core/model";
import { connections, useTransport } from "./connections";
import { DecoderWatch, PlaybackContext, sampleVideo } from "./playback";
import { parkPlayer, takePlayer, videoRoute, type Player } from "./warmPlayers";
import type { TileLook } from "./cameraState";

/** Tiles narrower than this get the small-tile quality. */
export const SMALL_TILE_PX = 480;
/** A window hidden this long stops its streams. */
export const HIDDEN_STOP_MS = 30_000;
/** A disconnected connection gets this long to come back before it is replaced. */
export const DISCONNECT_GRACE_MS = 3_000;
/** Consecutive failed player connections before showing Retry. */
export const UNAVAILABLE_AFTER = 3;
/** A connected peer can still be missing its first frame, or freeze later. */
export const FRAME_TIMEOUT_MS = 12_000;
export const FRAME_STALL_MS = 3_000;

/** Surface a stall early while giving the same decoder time to recover. */
export function frameHealth(gap: number) {
  return gap >= FRAME_TIMEOUT_MS ? "retry" : gap >= FRAME_STALL_MS ? "stalled" : "ok";
}
/** Longest wait for our own ICE candidates before sending the offer anyway. */
const GATHER_MS = 1_000;

/** Keep HD through short returns to the wall. Upgrades only wait for layout. */
export const qualityDelay = (want: Quality) => want === "sd" ? 10_000 : 800;

/** The quality a tile asks for: the saved one, else by its width. */
export function qualityFor(width: number, saved: Quality | null | undefined, small: Quality): Quality {
  if (saved) return saved;
  return width < SMALL_TILE_PX ? small : "hd";
}

/** The quality a live stream is playing, from its height; null while unknown. */
export const playingQuality = (height: number | null | undefined): Quality | null => (height == null ? null : height >= 720 ? "hd" : "sd");

export type WantInput = {
  /** The camera's state is live. */
  live: boolean;
  /** Any part of the tile is on screen. */
  inView: boolean;
  /** When the window was hidden, or null while it shows. */
  hiddenSince: number | null;
  now: number;
  /** Settings: Keep streams running in the background. */
  keepStreams: boolean;
};

/** Whether a tile should hold a connection now. */
export function streamWanted({ live, inView, hiddenSince, now, keepStreams }: WantInput): boolean {
  if (!live || !inView) return false;
  if (keepStreams || hiddenSince === null) return true;
  return now - hiddenSince < HIDDEN_STOP_MS;
}

/** The wait before connection attempt `attempt` (0 based) is retried. */
export const retryDelay = (attempt: number): number => Math.min(15_000, 1_000 * 2 ** Math.max(0, attempt));

/** The stream path whose camera leg dials on its first viewer (stream-server.md, kvs source, Lazy connect). */
export const LAZY_PATH = "webrtc";
/** The wait before offering again to a camera that is still dialing. */
export const DIAL_RETRY_MS = 1_000;

/**
 * Start an on-demand source by offering while it is connecting. The WebRTC
 * path also dials on its first offer for sources without a demand flag.
 */
type DemandStatus = Pick<StreamStatus, "state" | "path" | "onDemand"> & Partial<Pick<StreamStatus, "since">>;
export const dialsOnViewer = (stream: DemandStatus | undefined): boolean => stream?.state === "connecting" && (stream.onDemand === true || (stream.path === LAZY_PATH && stream.since == null));

/** Whether a player should run for the camera: its picture is live, or it dials on its first viewer. */
export const playerWanted = (picture: TileLook["picture"], stream: DemandStatus | undefined): boolean => picture === "live" || dialsOnViewer(stream);

/**
 * What a failed connection attempt leads to: the state to show, the wait
 * before the next offer and the attempt count after it. While the camera is
 * still dialing (`dialing`) the attempt is not counted and the wait is short.
 */
export function afterFailure({ wasLive, attempt, dialing }: { wasLive: boolean; attempt: number; dialing: boolean }): { state: RtcState; delay: number; attempt: number } {
  if (dialing) return { state: wasLive ? "reconnecting" : "connecting", delay: DIAL_RETRY_MS, attempt };
  const state: RtcState = attempt + 1 >= UNAVAILABLE_AFTER ? "unavailable" : wasLive ? "reconnecting" : "connecting";
  return { state, delay: retryDelay(attempt), attempt: attempt + 1 };
}

/**
 * - `idle`: no connection (stopped, or not wanted); the last frame stays.
 * - `connecting`: the first connection is coming up.
 * - `waiting`: connected, awaiting a decoded frame.
 * - `live`: connected and receiving video frames.
 * - `reconnecting`: it was live and dropped; trying again.
 * - `unavailable`: repeated failures. Pause until Retry or a new camera session.
 */
export type RtcState = "idle" | "connecting" | "waiting" | "live" | "reconnecting" | "unavailable";

/** A stalled decoder is still attached to the stream while it recovers. */
export function connectionStage(rtc: { state: RtcState; stream: MediaStream | null }, source: TileLook["state"]): 1 | 2 | 3 {
  if (rtc.state === "waiting" || (rtc.state === "reconnecting" && rtc.stream)) return 3;
  return source === "live" ? 2 : 1;
}

/** The tile's look with the connection's own state over a live camera. */
export function withConnection(look: TileLook, rtc: RtcState, name: string): TileLook {
  if (look.state !== "live" && !(rtc === "unavailable" && look.state === "connecting")) return look;
  if (rtc === "connecting" || rtc === "waiting") return { ...look, look: "connecting", motion: false, picture: "dim", overlay: "Connecting…", label: `${name}, connecting` };
  if (rtc === "unavailable") return {
    state: "offline", look: "offline", motion: false, picture: "none", overlay: null, action: "retry",
    label: `${name}, playback failed`,
    watermark: { icon: "offline", title: "No video", detail: null, reason: "Playback failed three times. Retry to reconnect." },
  };
  if (rtc === "reconnecting") return { ...look, look: "reconnecting", motion: false, picture: "dim", overlay: "Reconnecting…", label: `${name}, reconnecting` };
  return look;
}

// ---------------------------------------------------------------------------
// Hooks

/** Whether any part of the element is on screen (scrolled into its scroll container's view). */
export function useInView(ref: RefObject<Element | null>): boolean {
  // False until the observer's first report, so tiles below the fold never start a connection.
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") return setInView(true);
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) setInView(e.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return inView;
}

/** True once the window has been hidden for `HIDDEN_STOP_MS` (never while `keep`). */
export function useHiddenTooLong(keep: boolean): boolean {
  const [hiddenSince, setHiddenSince] = useState<number | null>(() => (document.visibilityState === "hidden" ? Date.now() : null));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const onChange = () => {
      setHiddenSince(document.visibilityState === "hidden" ? Date.now() : null);
      setNow(Date.now());
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  useEffect(() => {
    if (hiddenSince === null || keep) return;
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, hiddenSince + HIDDEN_STOP_MS - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [hiddenSince, keep]);
  return !streamWanted({ live: true, inView: true, hiddenSince, now, keepStreams: keep });
}

/** Resolves once ICE gathering is complete, or after `ms`. */
function gathered(pc: RTCPeerConnection, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const done = () => {
      clearTimeout(t);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => pc.iceGatheringState === "complete" && done();
    const t = setTimeout(done, ms);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

/**
 * Holds a WebRTC connection to `camera` while `active`, retrying with
 * backoff. `epoch` changes force a fresh connection (Reconnect).
 * `beforeStop` runs just before a connection closes, while its last frame
 * is still in the video element, so the tile can keep it. `dialing`
 * (`dialsOnViewer`) makes failed offers wait for the dial (`afterFailure`).
 */
export function useWebRtc(
  camera: CameraId,
  active: boolean,
  { epoch = 0, beforeStop, dialing = false, talk = false, visibleOffline = false }: {
    epoch?: number;
    beforeStop?: RefObject<(() => void) | null>;
    dialing?: boolean;
    talk?: boolean;
    visibleOffline?: boolean;
  },
): { listen: RTCDataChannel | null; channel: RTCDataChannel | null; stream: MediaStream | null; state: RtcState; frame: (stream: MediaStream) => void } {
  const transport = useTransport();
  const playback = useContext(PlaybackContext);
  const receive = useRef<((stream: MediaStream) => void) | null>(null);
  const frame = useCallback((media: MediaStream) => receive.current?.(media), []);
  const [listen, setListen] = useState<RTCDataChannel | null>(null);
  const [channel, setChannel] = useState<RTCDataChannel | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [state, setState] = useState<RtcState>("idle");
  // Read at each failure, so the camera's dial finishing never restarts the connection.
  const dialingRef = useRef(dialing);
  dialingRef.current = dialing;

  useEffect(() => {
    if (transport.suspended || !active) {
      setState("idle");
      setStream(null);
      if (transport.suspended || !visibleOffline) return;
    }
    const recovered = transport.recovered;
    const rearm = async () => {
      if (!recovered || recovered.has(camera)) return;
      recovered.add(camera);
      await execute("stream.restart", { camera, cached: true });
    };
    if (!active) {
      if (recovered && !recovered.has(camera)) return connections.add(!!playback, rearm);
      return;
    }
    let cancel: (() => void) | undefined;
    const enqueue = () => {
      cancel = connections.add(!!playback, async () => {
        await rearm();
        if (!closed) await connect();
      });
    };
    let closed = false;
    const route = window.location.hash;
    let player: Player | undefined;
    let voice: RTCDataChannel | undefined;
    let pc: RTCPeerConnection | null = null;
    let lastFrame = 0;
    let playing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let started: number | undefined;
    let watchdog: ReturnType<typeof setInterval> | undefined;
    // Live once in this run: a drop then reads as Reconnecting.
    const wasLive = { current: false };

    const drop = (leaving = false) => {
      clearInterval(watchdog);
      receive.current = null;
      setChannel(null);
      setListen(null);
      const old = pc;
      pc = null;
      if (!old) return;
      beforeStop?.current?.();
      old.ontrack = null;
      old.onconnectionstatechange = null;
      voice?.close();
      voice = undefined;
      const current = player;
      player = undefined;
      if (current) current.audio.onopen = current.audio.onclose = null;
      const next = window.location.hash;
      if (leaving && current && playing && old.connectionState === "connected" &&
          frameHealth(performance.now() - lastFrame) === "ok" && !document.hidden &&
          next !== route && videoRoute(route) && videoRoute(next)) {
        parkPlayer(camera, current);
      } else old.close();
    };
    const retry = () => {
      if (closed) return;
      drop();
      setStream(null);
      clearTimeout(timer);
      // A first connection that keeps failing has no stream to play (no stream server); until then it is Connecting.
      const next = afterFailure({ wasLive: wasLive.current, attempt, dialing: dialingRef.current && started !== undefined && performance.now() - started < 25_000 });
      attempt = next.attempt;
      setState(next.state);
      if (next.state !== "unavailable") timer = setTimeout(enqueue, next.delay);
    };

    const connect = async (warm?: Player) => {
      if (closed) return;
      started ??= performance.now();
      let mine: RTCPeerConnection;
      try {
        mine = warm?.pc ?? new RTCPeerConnection();
      } catch {
        return retry();
      }
      pc = mine;
      playback?.attach(performance.now());
      const decoder = new DecoderWatch();
      let sampling = false;
      let sampledAt = 0;
      const media = warm?.media ?? new MediaStream();
      lastFrame = 0;
      playing = false;
      receive.current = (source) => {
        if (source !== media || mine.connectionState !== "connected") return;
        lastFrame = performance.now();
        playback?.present(lastFrame);
        if (playing) return;
        playing = true;
        decoder.reset();
        attempt = 0;
        wasLive.current = true;
        setState("live");
      };
      // Bound the offer, answer and ICE handshake even if no state event arrives.
      timer = setTimeout(() => { if (pc === mine) retry(); }, 25_000);
      if (!warm) mine.addTransceiver("video", { direction: "recvonly" });
      const audio = warm?.audio ?? mine.createDataChannel("listen");
      player = { pc: mine, media, audio };
      if (audio.readyState === "open") setListen(audio);
      audio.binaryType = "arraybuffer";
      audio.onopen = () => { if (pc === mine) setListen(audio); };
      audio.onclose = () => { if (pc === mine) setListen(null); };
      if (talk) {
        const dc = mine.createDataChannel("talk:" + crypto.randomUUID(), { ordered: true, maxRetransmits: 0 });
        voice = dc;
        dc.onopen = () => { if (pc === mine) setChannel(dc); };
        dc.onclose = () => { if (pc === mine) setChannel(null); };
      }
      mine.ontrack = (e) => {
        if (pc !== mine) return;
        media.addTrack(e.track);
        setStream(media);
      };
      const connectionChanged = () => {
        if (pc !== mine) return;
        const st = mine.connectionState;
        if (st === "connected") {
          // Keep the warning dot while a replacement peer awaits its first frame.
          if (!playing) setState(wasLive.current ? "reconnecting" : "waiting");
          clearTimeout(timer);
          lastFrame = performance.now();
          clearInterval(watchdog);
          watchdog = setInterval(() => {
            if (document.hidden) lastFrame = performance.now();
            else if (pc === mine) {
              const now = performance.now();
              const health = frameHealth(now - lastFrame);
              if (health === "retry") return retry();
              if (health === "stalled" && playing) {
                playing = false;
                setState("reconnecting");
              }
              // A healthy wall pays no stats polling cost. The worker owns
              // source timeouts. Only replace a stuck local decoder early.
              if (!playback && health === "ok") return;
              if (sampling || now - sampledAt < 900) return;
              sampledAt = now;
              sampling = true;
              void sampleVideo(mine).catch(() => null).then(sample => {
                sampling = false;
                if (pc !== mine || document.hidden || mine.connectionState !== "connected") return;
                playback?.update(sample, performance.now());
                if (decoder.update(sample, performance.now() - lastFrame)) retry();
              });
            }
          }, 500);
        } else if (st === "failed" || st === "closed") {
          retry();
        } else if (st === "disconnected") {
          playing = false;
          if (wasLive.current) setState("reconnecting");
          clearTimeout(timer);
          timer = setTimeout(() => pc === mine && mine.connectionState !== "connected" && retry(), DISCONNECT_GRACE_MS);
        }
      };
      mine.onconnectionstatechange = connectionChanged;
      if (warm) {
        setStream(media);
        connectionChanged();
        return;
      }
      try {
        await mine.setLocalDescription(await mine.createOffer());
        await gathered(mine, GATHER_MS);
        if (pc !== mine) return;
        const res = await execute<{ answer: string }>("stream.connect", { camera, offer: mine.localDescription?.sdp ?? "" });
        if (pc !== mine) return;
        if (!res.ok) {
          // Pick up a failed source dial now. Active tiles share the local
          // status query, including the first address check and fallback.
          if (dialingRef.current && !document.hidden) invalidate(["stream.status"]);
          return retry();
        }
        await mine.setRemoteDescription({ type: "answer", sdp: res.result.answer });
      } catch {
        if (pc === mine) retry();
      }
    };

    setState("connecting");
    const warm = takePlayer(camera);
    if (warm) void connect(warm);
    else enqueue();
    return () => {
      closed = true;
      cancel?.();
      clearTimeout(timer);
      drop(true);
      setStream(null);
    };
  }, [camera, active, epoch, beforeStop, talk, playback, transport, visibleOffline]);

  return { listen, channel, stream, frame, state: active ? state : "idle" };
}
