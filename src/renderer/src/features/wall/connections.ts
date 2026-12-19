import { useSyncExternalStore } from "react";
import { clearWarmPlayers } from "./warmPlayers";

type Job = { selected: boolean; run: () => Promise<void> };

/** Leave a fourth slot for the open camera, even with three slow wall offers. */
export class ConnectionQueue {
  private waiting: Job[] = [];
  private running = 0;
  private nextWall = 0;
  private timer?: ReturnType<typeof setTimeout>;

  add(selected: boolean, run: Job["run"]) {
    const job = { selected, run };
    if (selected) this.waiting.unshift(job);
    else this.waiting.push(job);
    this.pump();
    return () => {
      this.waiting = this.waiting.filter(j => j !== job);
      this.pump();
    };
  }

  private pump() {
    clearTimeout(this.timer);
    const job = this.waiting[0];
    if (!job || this.running >= (job.selected ? 4 : 3)) return;
    const delay = this.nextWall - performance.now();
    if (!job.selected && delay > 0) {
      this.timer = setTimeout(() => this.pump(), Math.ceil(delay));
      return;
    }
    this.waiting.shift();
    this.running++;
    if (!job.selected) this.nextWall = performance.now() + 120;
    void job.run().finally(() => {
      this.running--;
      this.pump();
    });
    if (this.waiting.length) this.pump();
  }
}

export const connections = new ConnectionQueue();

type Wave = { suspended: boolean; recovered?: Set<string> };
let wave: Wave = { suspended: false };
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};
export const currentTransport = () => wave;
export const useTransport = () => useSyncExternalStore(subscribe, currentTransport, currentTransport);

export function watchTransport() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asleep = false;
  const publish = (next: Wave) => {
    clearWarmPlayers();
    wave = next;
    listeners.forEach(notify => notify());
  };
  function change(reason: "suspend" | "resume" | "network") {
    clearTimeout(timer);
    if (reason === "suspend") {
      asleep = true;
      publish({ suspended: true });
      return;
    }
    if (reason === "resume") asleep = false;
    // Chromium can report offline with a usable local network. Give routes
    // time to settle, then try visible cameras even without internet.
    if (!asleep) timer = setTimeout(() => publish({ suspended: false, recovered: new Set() }), 1000);
  }
  const network = () => change("network");
  window.addEventListener("online", network);
  window.addEventListener("offline", network);
  return {
    change,
    stop() {
      clearTimeout(timer);
      window.removeEventListener("online", network);
      window.removeEventListener("offline", network);
    },
  };
}
