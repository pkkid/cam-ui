#!/usr/bin/env node
/**
 * Renders the demo cameras' looping clips (test/fixtures/demo/README.md).
 * Dev-only: needs ffmpeg with librsvg and libx264 on the PATH. The clips are
 * committed, so nobody needs this to build or run the app.
 *
 *   node scripts/demo-clips.mjs                 # every clip into test/fixtures/demo/
 *   node scripts/demo-clips.mjs --only driveway # one camera (HD and SD)
 *   node scripts/demo-clips.mjs --out <dir>     # somewhere else, to compare
 *   node scripts/demo-clips.mjs --events        # only the event clips, from the SD clips already there
 *
 * Each camera's scene comes from src/core/demo/scenes.ts (invented, flat
 * shaded SVG). ffmpeg rasterizes it once at 2x, then builds a 10 s loop from
 * that still: a slow sinusoidal pan of the crop window, plus a passing car
 * (Driveway) or a swaying tree (Backyard), and light temporal sensor noise.
 * Every motion has a 10 s period or is out of sight at both ends, so the last
 * frame runs into the first without a jump. Output is raw H.264 Annex B.
 *
 * Event clips (`events/<name>.mp4`, one per scene, no night variant): the
 * first EVENT_SECONDS of the SD clip remuxed into MP4 without re-encoding,
 * so the demo's `eventMedia("clip")` and the Events player have a real file
 * that `<video>` plays and seeks.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { sceneSvg } from "../src/core/demo/scenes.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Clip length and rate. M2.4 paces frames from these; keep them in step with the README. */
const FPS = 15;
const SECONDS = 10;
/** Source scale: the 1600x900 scene is rasterized at this multiple so the pan moves in fine steps. */
const S = 2;
const W = 1600 * S;
const H = 900 * S;
/** The crop window is 90% of the scene; the pan sweeps the spare 10% and back once per loop. */
const CW = 1440 * S;
const CH = 810 * S;

/** Event clip length, in whole seconds (an IDR every second, so the cut lands on a keyframe). */
const EVENT_SECONDS = 4;

const VARIANTS = [
  { suffix: "", width: 1280, height: 720, kbps: 1000, level: "3.1" },
  { suffix: "-sd", width: 640, height: 360, kbps: 250, level: "3.0" },
];

/** File name -> scene, night look, and the extra moving element. */
const CLIPS = [
  { name: "front-door", scene: "porch" },
  { name: "driveway", scene: "driveway", extra: "car" },
  { name: "backyard", scene: "backyard", extra: "tree" },
  { name: "backyard-night", scene: "backyard", night: true, extra: "tree" },
  { name: "nursery", scene: "nursery" },
  { name: "garage", scene: "garage" },
  { name: "living-room", scene: "living" },
  { name: "shed", scene: "shed" },
];

// The backyard tree (trunk and crown) as scenes.ts draws it. It is cut from the
// still and drawn as its own layer so it can sway about the trunk's foot.
const TREE = [
  `<rect x="200" y="200" width="40" height="360" fill="#4a3a2c"/>`,
  `<circle cx="220" cy="190" r="140" fill="#355232"/><circle cx="130" cy="260" r="100" fill="#3d5c38"/><circle cx="320" cy="250" r="110" fill="#3a5735"/>`,
];
/** Pivot (trunk foot) and the layer's box, centred on the pivot because ffmpeg rotates about the centre. */
const TREE_PIVOT = { x: 220, y: 560 };
const TREE_BOX = { x: -260, y: 40, w: 960, h: 1040 };

/** A small invented hatchback, drawn in its own 260x90 box, facing right. */
const CAR = { w: 260, h: 90, y: 372, roadEnd: 1380 };
const CAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CAR.w} ${CAR.h}">
  <path d="M30 40 L70 8 H170 L215 40Z" fill="#7a3f36"/>
  <path d="M80 14 H160 L195 40 H62Z" fill="#a9bccb" opacity="0.85"/><path d="M128 14 V40" stroke="#7a3f36" stroke-width="6"/>
  <rect x="6" y="36" width="248" height="34" rx="12" fill="#8c4a3f"/>
  <rect x="236" y="44" width="16" height="10" rx="3" fill="#e8e3c8"/><rect x="8" y="44" width="12" height="10" rx="3" fill="#b8433a"/>
  <circle cx="62" cy="72" r="17" fill="#202326"/><circle cx="198" cy="72" r="17" fill="#202326"/>
  <circle cx="62" cy="72" r="7" fill="#8c8981"/><circle cx="198" cy="72" r="7" fill="#8c8981"/>
</svg>`;

const { values: args } = parseArgs({
  options: {
    out: { type: "string", default: join(ROOT, "test/fixtures/demo") },
    only: { type: "string" },
    keep: { type: "boolean", default: false },
    events: { type: "boolean", default: false },
  },
});

const clips = args.only ? CLIPS.filter((c) => c.name === args.only) : CLIPS;
if (clips.length === 0) throw new Error(`No clip named ${args.only}. Clips: ${CLIPS.map((c) => c.name).join(", ")}`);

const outDir = resolve(args.out);
mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "cam-ui-M2.2-demo-clips-"));

const ffmpeg = (argv) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...argv], { stdio: ["ignore", "inherit", "inherit"] });

/** Rasterize an SVG string to a PNG at a pixel size. */
function rasterize(svg, file, width, height) {
  const svgFile = `${file}.svg`;
  writeFileSync(svgFile, svg);
  ffmpeg(["-width", String(width), "-height", String(height), "-i", svgFile, "-frames:v", "1", "-pix_fmt", "rgba", file]);
  return file;
}

/** Drop a fragment the scene must contain, so a change to scenes.ts fails loudly instead of rendering wrong. */
function cut(svg, fragment) {
  if (!svg.includes(fragment)) throw new Error(`scenes.ts changed: fragment not found: ${fragment.slice(0, 60)}...`);
  return svg.replace(fragment, "");
}

/**
 * The scene without its baked-in film grain (a still grain would slide with
 * the pan; the clip adds moving noise instead). Both sceneSvg looks put the
 * grain in one full-frame rect.
 */
function sceneWithoutGrain(scene, night) {
  return sceneSvg(scene, { night }).replace(/<rect width="1600" height="900" filter="url\(#[^)]*-grain\)"\/>/, "");
}

/** The tree alone, in the scene's look (and night darkening), on a transparent box around its pivot. */
function treeLayerSvg(scene, night) {
  const full = sceneWithoutGrain(scene, night);
  const look = full.match(/<g filter="url\(#([^)]*-look)\)">/);
  if (!look) throw new Error("scenes.ts changed: look group not found");
  const defs = full.slice(full.indexOf("<defs>"), full.indexOf("</defs>") + "</defs>".length);
  const shade = night ? `<g opacity="0.12">${TREE.join("").replace(/fill="#[0-9a-f]+"/g, 'fill="#000"')}</g>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${TREE_BOX.x} ${TREE_BOX.y} ${TREE_BOX.w} ${TREE_BOX.h}">${defs}<g filter="url(#${look[1]})">${TREE.join("")}</g>${shade}</svg>`;
}

/** The filtergraph shared by both variants up to the scaled, noisy frame `[v]`. */
function buildGraph(clip, inputs) {
  const t = `2*PI*t/${SECONDS}`;
  const parts = [];
  let base = "[0:v]";
  if (clip.extra === "car") {
    // Drives left to right along the road between 2 s and 7 s, off screen
    // before and after, and slips behind the wall at the right.
    const x = `(-${CAR.w} + (${CAR.roadEnd + CAR.w})*clip((t-2)/5,0,1))*${S}`;
    parts.push(`[0:v]split[bg][wall]`);
    parts.push(`[wall]crop=${W - CAR.roadEnd * S}:${H}:${CAR.roadEnd * S}:0[wallc]`);
    parts.push(`[bg][${inputs.car}:v]overlay=x='${x}':y=${CAR.y * S}:eval=frame[withcar]`);
    parts.push(`[withcar][wallc]overlay=x=${CAR.roadEnd * S}:y=0[scene]`);
    base = "[scene]";
  } else if (clip.extra === "tree") {
    // Sways about 1 degree each way, twice per loop.
    const bw = TREE_BOX.w * S;
    const bh = TREE_BOX.h * S;
    parts.push(`[${inputs.tree}:v]rotate=a='0.018*sin(2*${t})':ow=${bw}:oh=${bh}:c=none[tree]`);
    parts.push(`[0:v][tree]overlay=x=${TREE_BOX.x * S}:y=${TREE_BOX.y * S}[scene]`);
    base = "[scene]";
  }
  // A slow pan: across the spare width and back once per loop, with a little vertical drift.
  const x = `(${W - CW})/2*(1-cos(${t}))`;
  const y = `(${H - CH})/2*(1+0.5*sin(${t}))`;
  parts.push(`${base}crop=${CW}:${CH}:x='${x}':y='${y}'[pan]`);
  return parts;
}

/** Remuxes the start of each scene's SD clip into `events/<name>.mp4`: MP4, faststart, no metadata, bit-exact. */
function eventClips() {
  const dir = join(outDir, "events");
  mkdirSync(dir, { recursive: true });
  for (const clip of clips.filter((c) => !c.night)) {
    const file = join(dir, `${clip.name}.mp4`);
    ffmpeg([
      "-f", "h264", "-framerate", String(FPS), "-i", join(outDir, `${clip.name}-sd.h264`),
      "-t", String(EVENT_SECONDS),
      "-c:v", "copy",
      "-movflags", "+faststart",
      "-map_metadata", "-1",
      "-fflags", "+bitexact", "-flags:v", "+bitexact",
      file,
    ]);
    console.log(file);
  }
}

try {
  for (const clip of args.events ? [] : clips) {
    const dir = join(work, clip.name);
    mkdirSync(dir);
    let svg = sceneWithoutGrain(clip.scene, clip.night === true);
    if (clip.extra === "tree") for (const f of TREE) svg = cut(svg, f);

    const inputs = {};
    const inArgs = ["-loop", "1", "-framerate", String(FPS), "-i", rasterize(svg, join(dir, "scene.png"), W, H)];
    if (clip.extra === "car") {
      inputs.car = 1;
      inArgs.push("-loop", "1", "-framerate", String(FPS), "-i", rasterize(CAR_SVG, join(dir, "car.png"), CAR.w * S, CAR.h * S));
    } else if (clip.extra === "tree") {
      inputs.tree = 1;
      const file = rasterize(treeLayerSvg(clip.scene, clip.night === true), join(dir, "tree.png"), TREE_BOX.w * S, TREE_BOX.h * S);
      inArgs.push("-loop", "1", "-framerate", String(FPS), "-i", file);
    }

    for (const v of VARIANTS) {
      const graph = [
        ...buildGraph(clip, inputs),
        `[pan]scale=${v.width}:${v.height}:flags=lanczos:out_color_matrix=bt709,format=yuv420p,noise=c0s=5:c0f=t,setsar=1[v]`,
      ].join(";");
      const file = join(outDir, `${clip.name}${v.suffix}.h264`);
      ffmpeg([
        ...inArgs,
        "-filter_complex", graph,
        "-map", "[v]",
        "-frames:v", String(FPS * SECONDS),
        "-r", String(FPS),
        "-c:v", "libx264",
        "-threads", "1",
        "-profile:v", "baseline",
        "-level:v", v.level,
        "-preset", "slow",
        "-g", String(FPS),
        "-keyint_min", String(FPS),
        "-sc_threshold", "0",
        "-bf", "0",
        "-b:v", `${v.kbps}k`,
        "-maxrate", `${v.kbps}k`,
        "-bufsize", `${v.kbps}k`,
        "-x264-params", "repeat-headers=1:aud=1:open-gop=0:colorprim=bt709:transfer=bt709:colormatrix=bt709",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
        "-bitexact",
        "-f", "h264",
        file,
      ]);
      console.log(file);
    }
  }
  eventClips();
} finally {
  if (args.keep) console.log(`Intermediate files kept in ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
