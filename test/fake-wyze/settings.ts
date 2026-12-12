import type { FakeDevice, FakeProperties } from "./fixtures";

type WriteEffect = "ignore" | "refuse" | "stale";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** One instance per server. These controls are in-process only, never HTTP routes. */
export function createFakeSettings(devices: Map<string, FakeDevice>, properties: (device: FakeDevice) => FakeProperties) {
  const props = new Map<string, FakeProperties>();
  const stale = new Map<string, FakeProperties>();
  const writes: { mac: string; pid: string; effect: WriteEffect }[] = [];
  const holds = new Set<{ mac: string; pid?: string; reached: ReturnType<typeof signal>; resume: ReturnType<typeof signal>; active: boolean }>();
  const initialOnline = new Map(Array.from(devices, ([mac, d]) => [mac, d.conn_state]));

  function device(mac: string) {
    const d = devices.get(mac);
    if (!d) throw new Error("Unknown fake camera");
    return d;
  }

  function current(d: FakeDevice): FakeProperties {
    let p = props.get(d.mac);
    if (!p) {
      p = { ...properties(d) };
      props.set(d.mac, p);
    }
    return p;
  }

  const controls = {
    /** External edits, including a split pair. Null removes an existing property. */
    change(mac: string, patch: Record<string, string | null>) {
      const d = device(mac);
      const original = properties(d);
      if (Object.keys(patch).some((pid) => !Object.hasOwn(original, pid))) throw new Error("Unknown fake property");
      const p = current(d);
      for (const [pid, value] of Object.entries(patch)) {
        if (value === null) delete p[pid];
        else p[pid] = value;
      }
    },
    offline(mac: string, offline = true) {
      const d = device(mac);
      d.conn_state = offline ? 0 : 1;
      current(d).P5 = String(d.conn_state);
    },
    nextWrite(mac: string, pid: string, effect: WriteEffect) {
      device(mac);
      writes.push({ mac, pid, effect });
    },
    /** With no pid, hold a device read. With a pid, hold that write's acknowledgement. */
    holdNext(mac: string, pid?: string) {
      device(mac);
      const hold = { mac, pid, reached: signal(), resume: signal(), active: false };
      holds.add(hold);
      return {
        reached: hold.reached.promise,
        release() {
          hold.resume.resolve();
          holds.delete(hold);
        },
      };
    },
    reset() {
      for (const h of holds) h.resume.resolve();
      holds.clear();
      writes.length = 0;
      stale.clear();
      props.clear();
      for (const [mac, state] of initialOnline) device(mac).conn_state = state;
    },
  };

  return {
    controls,
    current,
    read(d: FakeDevice) {
      const snapshot = stale.get(d.mac) ?? current(d);
      stale.delete(d.mac);
      return { ...snapshot };
    },
    write(d: FakeDevice, pid: string, value: string) {
      const index = writes.findIndex((w) => w.mac === d.mac && w.pid === pid);
      const effect = index < 0 ? undefined : writes.splice(index, 1)[0]?.effect;
      if (effect === "refuse") return false;
      const p = current(d);
      if (effect === "stale") stale.set(d.mac, { ...p });
      if (effect !== "ignore") p[pid] = value;
      return true;
    },
    async wait(mac: string, pid?: string) {
      for (const h of holds) {
        if (h.active || h.mac !== mac || h.pid !== pid) continue;
        h.active = true;
        h.reached.resolve();
        await h.resume.promise;
        return;
      }
    },
  };
}
