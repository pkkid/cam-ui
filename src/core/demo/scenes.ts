/**
 * Illustrated placeholder scenes for the demo cameras: invented, flat-shaded
 * pictures in a 1600 x 900 frame, ported from the mockups' procedural scenes
 * (docs/mockups/assets/mockup.js) plus the Shed. Each has a day and a night
 * (grayscale infrared) variant. They stand in for video until the demo clips
 * land (M2), and serve as the demo's event thumbnails.
 *
 * Pure strings, no DOM: the renderer can show one as an <img> data URL or
 * inline. Colours here are picture content, not UI colour, so the design
 * system's token rule does not apply.
 */

export const SCENE_IDS = ["porch", "driveway", "backyard", "nursery", "garage", "living", "shed"] as const;

export type SceneId = (typeof SCENE_IDS)[number];

export type SceneOptions = {
  /** Grayscale infrared look, as a camera with night vision on. */
  night?: boolean;
  /** Timestamp burned into the corner, as cameras do ("2026-12-04 16:42:07"). None when omitted. */
  time?: string;
  /** Accessible label; defaults to "<scene> camera". */
  label?: string;
};

const BODIES: Record<SceneId, string> = {
  porch: `
    <rect width="1600" height="900" fill="#8fa5b4"/>
    <rect y="260" width="1600" height="160" fill="#6c7f63"/>
    <path d="M0 330 Q400 300 800 320 T1600 310 V420 H0Z" fill="#59704f"/>
    <rect x="80" y="230" width="260" height="150" fill="#b9aa92"/><path d="M60 235 L210 150 L360 235Z" fill="#6d5a4c"/>
    <rect x="1180" y="240" width="300" height="140" fill="#a8a294"/><path d="M1160 245 L1330 165 L1500 245Z" fill="#5d5450"/>
    <rect y="380" width="1600" height="60" fill="#9a9790"/>
    <path d="M0 440 H1600 V900 H0Z" fill="#6f8a55"/>
    <path d="M620 440 L980 440 L1240 900 L360 900Z" fill="#b5ab9a"/>
    <path d="M640 520 H960 M600 600 H1000 M555 690 H1045 M500 790 H1100" stroke="#a39985" stroke-width="6"/>
    <path d="M0 640 Q120 560 260 620 Q330 700 250 900 H0Z" fill="#4f6b3d"/>
    <circle cx="1330" cy="700" r="95" fill="#4b6a3a"/><circle cx="1420" cy="640" r="80" fill="#557543"/>
    <rect x="1360" y="760" width="90" height="120" rx="10" fill="#8a5a3c"/>
    <rect x="0" y="0" width="140" height="900" fill="#e7ddd0" opacity="0.92"/>
    <rect x="140" y="0" width="22" height="900" fill="#c9bcab"/>
    <rect x="1490" y="0" width="110" height="900" fill="#d8cdbd"/>
    <rect x="190" y="760" width="120" height="70" rx="6" fill="#7b5b44"/><rect x="200" y="742" width="100" height="22" rx="4" fill="#9a7457"/>`,
  driveway: `
    <rect width="1600" height="900" fill="#a9bccb"/>
    <rect y="300" width="1600" height="120" fill="#7d8f74"/>
    <rect x="120" y="190" width="420" height="200" fill="#c7beae"/><path d="M90 200 L330 90 L570 200Z" fill="#665a52"/>
    <rect x="190" y="270" width="70" height="60" fill="#8ea2b0"/><rect x="400" y="270" width="70" height="60" fill="#8ea2b0"/>
    <rect x="980" y="210" width="380" height="180" fill="#b3aa9b"/><path d="M950 220 L1170 120 L1390 220Z" fill="#594f4b"/>
    <circle cx="760" cy="270" r="90" fill="#62805a"/><circle cx="840" cy="300" r="70" fill="#6d8b62"/><rect x="785" y="320" width="18" height="80" fill="#5a4636"/>
    <rect y="400" width="1600" height="70" fill="#5f5f5c"/><path d="M0 435 H1600" stroke="#d9cf8f" stroke-width="5" stroke-dasharray="60 50"/>
    <rect y="470" width="1600" height="430" fill="#78925f"/>
    <path d="M520 470 L1080 470 L1500 900 L100 900Z" fill="#9b9891"/>
    <path d="M800 470 L800 900" stroke="#8c8981" stroke-width="5"/>
    <g transform="translate(560 560)">
      <path d="M20 150 L60 60 Q80 30 130 30 H350 Q400 30 420 60 L470 150 Z" fill="#3e566b"/>
      <rect x="0" y="140" width="490" height="110" rx="26" fill="#4a6780"/>
      <path d="M90 66 H380 L410 140 H70Z" fill="#9fb3c2" opacity="0.85"/>
      <rect x="30" y="170" width="70" height="26" rx="8" fill="#e8e3c8"/><rect x="390" y="170" width="70" height="26" rx="8" fill="#e8e3c8"/>
      <rect x="190" y="200" width="110" height="26" rx="4" fill="#d7d2c4"/>
      <rect x="40" y="240" width="80" height="44" rx="12" fill="#202326"/><rect x="370" y="240" width="80" height="44" rx="12" fill="#202326"/>
    </g>
    <rect x="1380" y="0" width="220" height="900" fill="#cfc3b2"/><rect x="1380" y="0" width="16" height="900" fill="#b4a794"/>`,
  backyard: `
    <rect width="1600" height="900" fill="#25303a"/>
    <circle cx="1280" cy="120" r="40" fill="#d8d3b8" opacity="0.5"/>
    <path d="M0 330 Q300 220 600 300 T1200 260 T1600 290 V520 H0Z" fill="#2f3d33"/>
    ${Array.from({ length: 25 }, (_, i) => `<rect x="${i * 64}" y="300" width="56" height="230" fill="#8a6a4e"/>`).join("")}<rect y="380" width="1600" height="10" fill="#6f553f"/>
    <rect y="520" width="1600" height="380" fill="#4b6b3d"/>
    <path d="M0 900 L0 760 Q400 720 760 760 T1600 740 V900Z" fill="#7d7a73"/>
    <rect x="200" y="200" width="40" height="360" fill="#4a3a2c"/>
    <circle cx="220" cy="190" r="140" fill="#355232"/><circle cx="130" cy="260" r="100" fill="#3d5c38"/><circle cx="320" cy="250" r="110" fill="#3a5735"/>
    <g transform="translate(1040 600)"><rect x="0" y="0" width="160" height="16" rx="4" fill="#cbc4b4"/><rect x="10" y="16" width="10" height="110" fill="#a49d8e"/><rect x="140" y="16" width="10" height="110" fill="#a49d8e"/>
      <rect x="-110" y="40" width="80" height="12" rx="3" fill="#bdb6a6"/><rect x="-110" y="-30" width="12" height="160" fill="#a49d8e"/><rect x="-42" y="52" width="10" height="70" fill="#a49d8e"/></g>
    <g transform="translate(640 560)"><rect x="0" y="0" width="150" height="90" rx="40" fill="#2c2c2c"/><rect x="62" y="90" width="12" height="120" fill="#3a3a3a"/><rect x="20" y="205" width="110" height="10" fill="#3a3a3a"/></g>`,
  nursery: `
    <rect width="1600" height="900" fill="#d7cbb8"/>
    <rect y="0" width="1600" height="560" fill="#c9d3cf"/>
    <rect x="1080" y="70" width="360" height="300" fill="#e9eef0"/><rect x="1080" y="70" width="360" height="300" fill="none" stroke="#f3efe8" stroke-width="18"/>
    <path d="M1258 70 V370 M1080 220 H1440" stroke="#f3efe8" stroke-width="12"/>
    <path d="M1040 50 Q1060 250 1030 420 H1100 Q1080 230 1100 50Z" fill="#b9a2a7"/><path d="M1420 50 Q1440 250 1410 420 H1480 Q1460 230 1480 50Z" fill="#b9a2a7"/>
    <rect y="560" width="1600" height="340" fill="#bca98f"/>
    <ellipse cx="760" cy="800" rx="520" ry="80" fill="#d9c9ad"/>
    <rect x="300" y="400" width="920" height="40" rx="14" fill="#f4efe6"/>
    ${Array.from({ length: 16 }, (_, i) => `<rect x="${330 + i * 56}" y="430" width="16" height="300" rx="6" fill="#efe9df"/>`).join("")}
    <rect x="300" y="720" width="920" height="40" rx="14" fill="#f4efe6"/>
    <rect x="300" y="400" width="30" height="420" rx="8" fill="#e9e2d6"/><rect x="1190" y="400" width="30" height="420" rx="8" fill="#e9e2d6"/>
    <rect x="350" y="600" width="820" height="120" rx="30" fill="#e8dce8" opacity="0.9"/>
    <path d="M760 0 V170" stroke="#9c8f7f" stroke-width="4"/>
    <path d="M640 170 H880" stroke="#9c8f7f" stroke-width="5"/>
    <circle cx="660" cy="230" r="26" fill="#e7b6a5"/><circle cx="760" cy="250" r="26" fill="#a9c6d9"/><circle cx="860" cy="230" r="26" fill="#d9cf8f"/>
    <path d="M660 170 V204 M760 170 V224 M860 170 V204" stroke="#9c8f7f" stroke-width="3"/>
    <rect x="80" y="440" width="150" height="300" rx="10" fill="#a88f74"/><rect x="95" y="460" width="120" height="80" rx="6" fill="#bea58a"/><rect x="95" y="560" width="120" height="80" rx="6" fill="#bea58a"/>`,
  garage: `
    <rect width="1600" height="900" fill="#9a958c"/>
    <rect y="560" width="1600" height="340" fill="#7e7a73"/>
    <rect x="260" y="120" width="1080" height="440" fill="#c9c4b8"/>
    ${Array.from({ length: 5 }, (_, i) => `<rect x="260" y="${120 + i * 88}" width="1080" height="6" fill="#b2ac9f"/>`).join("")}
    <rect x="60" y="200" width="160" height="360" fill="#6f6a62"/><rect x="70" y="220" width="140" height="10" fill="#8c867c"/><rect x="70" y="330" width="140" height="10" fill="#8c867c"/><rect x="70" y="440" width="140" height="10" fill="#8c867c"/>
    <rect x="90" y="250" width="40" height="78" fill="#a3553f"/><rect x="140" y="270" width="50" height="58" fill="#4f6b8a"/>
    <rect x="1380" y="380" width="160" height="180" rx="8" fill="#5a5650"/>
    <path d="M600 900 L700 600 H900 L1000 900Z" fill="#8b867e"/>`,
  living: `
    <rect width="1600" height="900" fill="#cfc0a8"/>
    <rect y="600" width="1600" height="300" fill="#9b7f61"/>
    <rect x="120" y="120" width="380" height="300" fill="#b9c8d0"/><rect x="120" y="120" width="380" height="300" fill="none" stroke="#e8dfcf" stroke-width="16"/>
    <rect x="1000" y="220" width="420" height="250" rx="8" fill="#2a2a2a"/><rect x="1180" y="470" width="60" height="40" fill="#3a3a3a"/>
    <rect x="960" y="510" width="500" height="110" rx="8" fill="#7e6a55"/>
    <g transform="translate(250 470)"><rect x="0" y="60" width="620" height="170" rx="40" fill="#6b7f8c"/><rect x="0" y="0" width="620" height="120" rx="40" fill="#748997"/>
      <rect x="30" y="80" width="270" height="80" rx="24" fill="#8399a6"/><rect x="320" y="80" width="270" height="80" rx="24" fill="#8399a6"/></g>
    <rect x="70" y="350" width="10" height="330" fill="#5b4a3a"/><path d="M20 350 H130 L105 270 H45Z" fill="#e9dcc0"/>
    <ellipse cx="760" cy="800" rx="360" ry="60" fill="#b9a27f"/>`,
  // Not in the mockups: a garden shed seen from the lawn, for the video-only camera.
  shed: `
    <rect width="1600" height="900" fill="#b4c4cf"/>
    <path d="M0 380 Q300 320 640 360 T1600 340 V520 H0Z" fill="#6f8566"/>
    <circle cx="1380" cy="300" r="120" fill="#58744f"/><circle cx="1480" cy="340" r="90" fill="#62805a"/><rect x="1420" y="380" width="20" height="120" fill="#5a4636"/>
    <rect y="500" width="1600" height="400" fill="#77935d"/>
    <g transform="translate(420 200)">
      <path d="M-40 140 L330 0 L700 140Z" fill="#5e4e44"/>
      <rect x="0" y="140" width="660" height="400" fill="#9c7a58"/>
      ${Array.from({ length: 11 }, (_, i) => `<rect x="${i * 60}" y="140" width="4" height="400" fill="#87684a"/>`).join("")}
      <rect x="240" y="250" width="180" height="290" fill="#6f553f"/><rect x="250" y="260" width="160" height="270" fill="#7d6047"/>
      <path d="M250 260 L410 530 M410 260 L250 530" stroke="#6f553f" stroke-width="10"/>
      <circle cx="395" cy="400" r="9" fill="#cbc4b4"/>
      <rect x="500" y="230" width="110" height="90" fill="#a9bccb"/><path d="M555 230 V320 M500 275 H610" stroke="#e9e2d6" stroke-width="8"/>
      <rect x="490" y="320" width="130" height="14" fill="#87684a"/>
      <rect x="80" y="420" width="120" height="120" rx="8" fill="#5f6f4f"/><circle cx="110" cy="545" r="18" fill="#2c2c2c"/><circle cx="175" cy="545" r="18" fill="#2c2c2c"/><path d="M200 430 L260 360" stroke="#3a3a3a" stroke-width="8"/>
    </g>
    <path d="M760 900 L820 740 H900 L980 900Z" fill="#b5ab9a"/>
    <circle cx="180" cy="760" r="60" fill="#4f6b3d"/><circle cx="260" cy="790" r="48" fill="#557543"/>
    <rect x="1180" y="700" width="160" height="16" rx="4" fill="#cbc4b4"/><rect x="1190" y="716" width="10" height="90" fill="#a49d8e"/><rect x="1320" y="716" width="10" height="90" fill="#a49d8e"/>`,
};

/** The full SVG document for a scene, ready for an <img> data URL or inline use. */
export function sceneSvg(scene: SceneId, opts: SceneOptions = {}): string {
  const night = opts.night === true;
  const id = `cu-${scene}-${night ? "n" : "d"}`;
  const look = night
    ? `<feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="1.15" intercept="-0.05"/><feFuncG type="linear" slope="1.15" intercept="-0.05"/><feFuncB type="linear" slope="1.15" intercept="-0.05"/></feComponentTransfer>`
    : `<feColorMatrix type="saturate" values="0.92"/>`;
  const stamp =
    opts.time === undefined
      ? ""
      : `<text x="1570" y="866" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="30" fill="#fff" opacity="0.86" style="paint-order:stroke" stroke="rgb(0 0 0 / 45%)" stroke-width="5">${escapeXml(opts.time)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${escapeXml(opts.label ?? `${scene} camera`)}">
  <defs>
    <filter id="${id}-look" color-interpolation-filters="sRGB">${look}</filter>
    <filter id="${id}-grain"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="table" tableValues="0 ${night ? 0.16 : 0.07}"/></feComponentTransfer></filter>
  </defs>
  <g filter="url(#${id}-look)">${BODIES[scene]}</g>
  <rect width="1600" height="900" filter="url(#${id}-grain)"/>
  ${night ? `<rect width="1600" height="900" fill="#000" opacity="0.12"/>` : ""}
  ${stamp}
</svg>`;
}

/** A scene as a `data:image/svg+xml` URL. */
export function sceneDataUrl(scene: SceneId, opts: SceneOptions = {}): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sceneSvg(scene, opts))}`;
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
