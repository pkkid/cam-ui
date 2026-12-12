/**
 * Pan and tilt input for the Camera view (docs/ux/pages/camera.md): the
 * D-pad, the arrow keys and a drag on the video all feed one repeater that
 * sends `camera.ptz.move` one step at a time while a direction is held, no
 * faster than the camera's step pace and never with a step still on its way
 * (a slow camera paces itself). A tap sends one step. A failed step stops
 * the repeat and shows one toast. The pure pieces (`createPtzRepeater`,
 * `ptzKey`, `dragDirection`) are tested in node.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { execute } from "~/app/useCommand";
import { toast } from "~/components/ui/toast";
import type { CameraView, PtzDirection } from "../../../../core/model";

/**
 * The step pace: one step (10° of pan or 5° of tilt) at the speed streamd
 * asks for takes about this long on a Pan camera, so steps sent faster only
 * queue up in the camera and it keeps moving after release.
 */
export const PTZ_STEP_MS = 300;

/** How far a drag goes, in px, before it moves the camera. */
export const DRAG_DEAD_ZONE = 24;

export type PtzRepeater = {
  /** Holds a direction: one step now (when the pace allows), then one per step while held. Replaces any held direction. */
  start(direction: PtzDirection): void;
  /** Lets go of `direction` (or whatever is held when omitted). */
  stop(direction?: PtzDirection): void;
  readonly held: PtzDirection | null;
};

export type RepeaterOptions = {
  stepMs?: number;
  clock?: () => number;
  /** Told when the held direction changes (the D-pad lights it). */
  onHeld?: (direction: PtzDirection | null) => void;
};

/**
 * The repeat loop. `send` returns false (or rejects) when a step failed;
 * the repeat then stops, and `start` does nothing until the press ends
 * (a `stop`), so a held key or drag never retries a failing camera.
 */
export function createPtzRepeater(send: (direction: PtzDirection) => Promise<boolean>, opts: RepeaterOptions = {}): PtzRepeater {
  const stepMs = opts.stepMs ?? PTZ_STEP_MS;
  const clock = opts.clock ?? Date.now;
  let held: PtzDirection | null = null;
  /** A step failed: starts are ignored until the press ends (any stop), so a held key or drag cannot retry. */
  let failed = false;
  let busy = false;
  let last = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const hold = (direction: PtzDirection | null) => {
    if (held === direction) return;
    held = direction;
    opts.onHeld?.(direction);
  };
  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const done = (ok: boolean) => {
    busy = false;
    if (!ok) {
      failed = true;
      hold(null);
    }
    tick();
  };
  const tick = () => {
    timer = null;
    if (held === null || busy) return;
    const wait = last + stepMs - clock();
    if (wait > 0) {
      timer = setTimeout(tick, wait);
      return;
    }
    busy = true;
    last = clock();
    send(held).then(done, () => done(false));
  };

  return {
    start(direction) {
      if (failed) return;
      hold(direction);
      if (timer === null) tick();
    },
    stop(direction) {
      if (direction !== undefined && held !== null && held !== direction) return;
      failed = false;
      hold(null);
      clear();
    },
    get held() {
      return held;
    },
  };
}

const ARROWS: Record<string, PtzDirection> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** An arrow key with no modifier: its direction, else null. */
export function ptzKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): PtzDirection | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  return ARROWS[e.key] ?? null;
}

/**
 * The direction a drag points, from where it started (screen px, y down):
 * the longer axis wins, and nothing inside the dead zone. Dragging toward a
 * side turns the camera to look that way, as a joystick.
 */
export function dragDirection(dx: number, dy: number, dead = DRAG_DEAD_ZONE): PtzDirection | null {
  if (Math.hypot(dx, dy) < dead) return null;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy > 0 ? "down" : "up";
}

/** Anything open over the view keeps the arrow keys for itself, as fields do. */
const OVERLAY = '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]';
function inField(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('[data-slot="ptz-dpad"]')) return false;
  return target.isContentEditable || !!target.closest(
    'input,textarea,select,[role="slider"],[role="radiogroup"],[role="tablist"],[data-video-overlay],[data-slot="camera-panel"]',
  );
}

/** Keeps a pointer's events on `el` while held; a pointer that is already gone throws, which changes nothing. */
export function capture(el: Element, pointerId: number): void {
  try {
    el.setPointerCapture?.(pointerId);
  } catch {
    // Not an active pointer (released already, or synthetic).
  }
}

/** Where a drag started and where it is now, relative to the element given to `usePtz`, for the crosshair. */
export type PtzDrag = { x: number; y: number; direction: PtzDirection | null };

export type Ptz = {
  held: PtzDirection | null;
  press(direction: PtzDirection): void;
  release(direction?: PtzDirection): void;
  home(): void;
  drag: PtzDrag | null;
};

/**
 * Pan and tilt for one camera. `enabled` false (no `ptz`, not live) leaves
 * the keys and the video alone. `area` is the element the crosshair is
 * placed in; a drag starts only on the video box inside it (`[data-camera]`).
 */
export function usePtz(camera: Pick<CameraView, "id" | "displayName">, enabled: boolean, area: React.RefObject<HTMLElement | null>): Ptz {
  const [held, setHeld] = useState<PtzDirection | null>(null);
  const [drag, setDrag] = useState<PtzDrag | null>(null);
  const repeater = useRef<PtzRepeater | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const r = createPtzRepeater(
      async (direction) => {
        const res = await execute("camera.ptz.move", { camera: camera.id, direction });
        if (!res.ok) toast.error(`Could not move ${camera.displayName}`, { detail: res.error.message });
        return res.ok;
      },
      { onHeld: setHeld },
    );
    repeater.current = r;
    return () => {
      r.stop();
      repeater.current = null;
      setHeld(null);
      setDrag(null);
    };
  }, [enabled, camera.id, camera.displayName]);

  // Arrow keys: hold to keep moving. Key repeat is ignored; the repeater sets the pace.
  useEffect(() => {
    if (!enabled) return;
    const down = (e: KeyboardEvent) => {
      const direction = ptzKey(e);
      if (direction === null || e.defaultPrevented || inField(e.target) || document.querySelector(OVERLAY)) return;
      e.preventDefault();
      if (!e.repeat || repeater.current?.held !== direction) repeater.current?.start(direction);
    };
    const up = (e: KeyboardEvent) => {
      const direction = ARROWS[e.key];
      if (direction) repeater.current?.stop(direction);
    };
    const blur = () => repeater.current?.stop();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [enabled]);

  // A drag on the video: a joystick from where it started.
  useEffect(() => {
    const el = area.current;
    if (!enabled || !el) return;
    let origin: { x: number; y: number; id: number; captured: boolean } | null = null;
    const local = (e: PointerEvent) => {
      const box = el.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !(e.target instanceof Element)) return;
      if (!e.target.closest("[data-camera]") || e.target.closest("button,a,input,[role=slider],[data-video-overlay]")) return;
      const p = local(e);
      // No capture yet: a click or double-click (full screen) on the video still reaches it.
      origin = { ...p, id: e.pointerId, captured: false };
      setDrag({ ...p, direction: null });
    };
    const move = (e: PointerEvent) => {
      if (!origin || e.pointerId !== origin.id) return;
      // Released outside before the drag captured the pointer.
      if (e.buttons === 0) return end(e);
      const p = local(e);
      const direction = dragDirection(p.x - origin.x, p.y - origin.y);
      if (direction && !origin.captured) {
        origin.captured = true;
        capture(el, e.pointerId);
      }
      if (direction) repeater.current?.start(direction);
      else repeater.current?.stop();
      setDrag((d) => (d && d.direction === direction ? d : { x: origin?.x ?? 0, y: origin?.y ?? 0, direction }));
    };
    const end = (e: PointerEvent) => {
      if (!origin || e.pointerId !== origin.id) return;
      origin = null;
      repeater.current?.stop();
      setDrag(null);
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
    };
  }, [enabled, area]);

  const press = useCallback((direction: PtzDirection) => repeater.current?.start(direction), []);
  const release = useCallback((direction?: PtzDirection) => repeater.current?.stop(direction), []);
  const home = useCallback(() => {
    repeater.current?.stop();
    void execute("camera.ptz.home", { camera: camera.id }).then((res) => {
      if (!res.ok) toast.error(`Could not turn ${camera.displayName} home`, { detail: res.error.message });
    });
  }, [camera.id, camera.displayName]);

  return { held, press, release, home, drag };
}
