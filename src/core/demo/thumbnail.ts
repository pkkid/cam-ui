/**
 * The demo's "cloud thumbnail" for `camera.snapshot`: a small PNG of the
 * camera's invented scene (scenes.ts), drawn from the scene's rectangles and
 * circles with no image library. It stands in for a brand thumbnail such as
 * Wyze's `camera_thumbnails`; it is never a real camera's picture.
 */

import { deflateSync } from "node:zlib";
import type { Picture } from "../backend";
import { type SceneId, sceneSvg } from "./scenes";

export const THUMB_WIDTH = 320;
export const THUMB_HEIGHT = 180;
/** scenes.ts draws in a 1600 x 900 frame. */
const SCALE = THUMB_WIDTH / 1600;

type Rgb = [number, number, number];

const attr = (tag: string, name: string): string | null => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
const num = (tag: string, name: string, fallback = 0): number => {
  const v = Number(attr(tag, name));
  return Number.isFinite(v) && attr(tag, name) !== null ? v : fallback;
};

function hex(fill: string | null): Rgb | null {
  const m = fill ? /^#([0-9a-f]{6})$/i.exec(fill) : null;
  if (!m?.[1]) return null;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The scene's pixels, RGB, row by row. Shapes inside transformed groups are left out. */
export function scenePixels(scene: SceneId, night: boolean): Uint8Array {
  const px = new Uint8Array(THUMB_WIDTH * THUMB_HEIGHT * 3);
  const svg = sceneSvg(scene, { night }).replace(/<defs>[\s\S]*?<\/defs>/, "").replace(/<g transform[\s\S]*?<\/g>/g, "");
  const paint = (x: number, y: number, c: Rgb, a: number) => {
    if (x < 0 || y < 0 || x >= THUMB_WIDTH || y >= THUMB_HEIGHT) return;
    const i = (y * THUMB_WIDTH + x) * 3;
    for (let k = 0; k < 3; k++) px[i + k] = Math.round((px[i + k] as number) * (1 - a) + c[k as 0 | 1 | 2] * a);
  };
  for (const [tag, kind] of svg.matchAll(/<(rect|circle)\b[^>]*>/g)) {
    const color = hex(attr(tag, "fill"));
    if (!color) continue;
    const a = Math.min(1, Math.max(0, num(tag, "opacity", 1)));
    if (kind === "rect") {
      const x0 = Math.round(num(tag, "x") * SCALE);
      const y0 = Math.round(num(tag, "y") * SCALE);
      const x1 = Math.round((num(tag, "x") + num(tag, "width")) * SCALE);
      const y1 = Math.round((num(tag, "y") + num(tag, "height")) * SCALE);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) paint(x, y, color, a);
    } else {
      const cx = num(tag, "cx") * SCALE;
      const cy = num(tag, "cy") * SCALE;
      const r = num(tag, "r") * SCALE;
      for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) paint(x, y, color, a);
    }
  }
  if (night) {
    for (let i = 0; i < px.length; i += 3) {
      const g = Math.round(0.3 * (px[i] as number) + 0.59 * (px[i + 1] as number) + 0.11 * (px[i + 2] as number));
      px[i] = px[i + 1] = px[i + 2] = g;
    }
  }
  return px;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 255] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** RGB pixels as a PNG file. */
export function encodePng(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(rows, y * (width * 3 + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array(0))]));
}

/** A demo camera's thumbnail, taken at `takenAt`. */
export function demoThumbnail(scene: SceneId, night: boolean, takenAt: number): Picture {
  return { data: encodePng(scenePixels(scene, night), THUMB_WIDTH, THUMB_HEIGHT), mimeType: "image/png", takenAt, width: THUMB_WIDTH, height: THUMB_HEIGHT };
}
