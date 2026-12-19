import type { CameraId } from "../../../../core/model";

// The worker has a further 15s idle grace after the local peer closes.
export const WARM_PLAYER_MS = 45_000;

export type Player = {
  pc: RTCPeerConnection;
  media: MediaStream;
  audio: RTCDataChannel;
};

type Parked = {
  player: Player;
  video: HTMLVideoElement;
  timer: ReturnType<typeof setTimeout>;
  expires: number;
};

const parked = new Map<CameraId, Parked>();

export function videoRoute(hash: string): boolean {
  return hash === "" || hash === "#/" || hash.startsWith("#/camera/");
}

function release(camera: CameraId): Player | undefined {
  const entry = parked.get(camera);
  if (!entry) return;
  parked.delete(camera);
  clearTimeout(entry.timer);
  entry.player.pc.onconnectionstatechange = null;
  entry.video.srcObject = null;
  return entry.player;
}

export function clearWarmPlayers() {
  for (const id of parked.keys()) release(id)?.pc.close();
}

export function takePlayer(camera: CameraId): Player | undefined {
  const entry = parked.get(camera);
  if (!entry) return;
  const player = release(camera)!;
  if (performance.now() < entry.expires && player.pc.connectionState === "connected" && player.media.active) return player;
  player.pc.close();
}

// Leave the decoder attached to a muted, off-DOM sink. Never dial, retry,
// retain Talk or subscribe to sound while nobody is watching.
export function parkPlayer(camera: CameraId, player: Player) {
  release(camera)?.pc.close();
  const expire = () => {
    if (parked.get(camera) === entry) release(camera)?.pc.close();
  };
  const video = document.createElement("video");
  video.muted = true;
  video.srcObject = player.media;
  const entry: Parked = { player, video, timer: setTimeout(expire, WARM_PLAYER_MS), expires: performance.now() + WARM_PLAYER_MS };
  parked.set(camera, entry);
  player.pc.onconnectionstatechange = () => {
    if (player.pc.connectionState !== "connected") expire();
  };
  void video.play().catch(expire);
}
