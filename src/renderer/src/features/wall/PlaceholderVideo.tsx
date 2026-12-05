/**
 * The picture in a wall tile until there is video (M2 replaces it with a
 * <video>): the camera's illustrated scene from the demo's `scenes.ts`,
 * panning slowly so the tile reads as live, with a ticking timestamp in the
 * corner as cameras burn into their picture. A night variant when the
 * camera's night vision is on. With reduced motion it holds still.
 *
 * Scenes belong to the demo cameras; any other camera gets one picked from
 * its id, so a tile is never empty while M1 has no video. The timestamp and
 * scene colours are picture content, not UI colour.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { createFixtures } from "../../../../core/demo/fixtures";
import { SCENE_IDS, type SceneId, sceneDataUrl } from "../../../../core/demo/scenes";
import type { CameraView } from "../../../../core/model";

let demoScenes: Map<string, SceneId> | null = null;

/** The camera's scene: a demo camera's own, else one picked from its id (stable across renames). */
export function sceneFor(id: string): SceneId {
  demoScenes ??= new Map(createFixtures(0).cameras.map((dc) => [dc.camera.id, dc.scene]));
  const own = demoScenes.get(id);
  if (own) return own;
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SCENE_IDS[h % SCENE_IDS.length] as SceneId;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-12-04 16:42:07" in the computer's time zone, as a camera stamps it. */
export function stampTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** The current time, ticking every second while `on`. */
function useClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

type Props = {
  camera: Pick<CameraView, "id" | "displayName" | "settings">;
  /** `cover` fills the tile (every layout); `contain` letterboxes it ("1 x 1"). */
  fit?: "cover" | "contain";
  /** The last frame under a word (Connecting, Reconnecting): 40% and still. */
  dim?: boolean;
  /** Spreads the pans so tiles never move in step. */
  index?: number;
  className?: string;
};

export function PlaceholderVideo({ camera, fit = "cover", dim = false, index = 0, className }: Props) {
  const night = camera.settings.nightVision === "on";
  const scene = sceneFor(camera.id);
  const src = useMemo(() => sceneDataUrl(scene, { night, label: camera.displayName }), [scene, night, camera.displayName]);
  const img = useRef<HTMLImageElement>(null);
  const now = useClock(!dim);

  // The slow pan: a few percent each way over half a minute or so, alternating.
  useEffect(() => {
    const el = img.current;
    if (!el || dim || reducedMotion() || typeof el.animate !== "function") return;
    const anim = el.animate(
      [{ transform: "scale(1.08) translate(-1.6%, -0.6%)" }, { transform: "scale(1.08) translate(1.6%, 0.6%)" }],
      { duration: 26_000 + (index % 5) * 3_700, iterations: Number.POSITIVE_INFINITY, direction: "alternate", easing: "ease-in-out", delay: -(index * 5_300) },
    );
    return () => anim.cancel();
  }, [dim, index]);

  return (
    <div aria-hidden className={cn("absolute inset-0 grid place-items-center overflow-hidden", className)} style={fit === "contain" ? { containerType: "size" } : undefined}>
      <div
        className={cn("relative overflow-hidden", fit === "contain" ? "aspect-video" : "size-full", dim && "opacity-40")}
        // Letterboxed: the largest 16:9 box in the tile.
        style={fit === "contain" ? { width: "min(100cqw, 100cqh * 16 / 9)" } : undefined}
      >
        <img ref={img} src={src} alt="" draggable={false} className="size-full select-none object-cover" />
        {!dim && (
          <svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" className="pointer-events-none absolute inset-0 size-full">
            <text
              x="1570"
              y="866"
              textAnchor="end"
              fontFamily="ui-monospace, Menlo, monospace"
              fontSize="30"
              fill="#fff"
              opacity="0.86"
              stroke="rgb(0 0 0 / 45%)"
              strokeWidth="5"
              style={{ paintOrder: "stroke" }}
            >
              {stampTime(now)}
            </text>
          </svg>
        )}
      </div>
    </div>
  );
}
