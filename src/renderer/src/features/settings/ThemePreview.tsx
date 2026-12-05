/**
 * Theme previews for Settings, Appearance, ported from Mesh UI's
 * features/account/ThemePreview.tsx (itself from T3 Code's
 * ThemePreviewCircles.tsx and ThemeWireframe.tsx, MIT). A circle is a soft
 * blend of a theme's canvas, accent and action colours; a wireframe is a tiny
 * Cam UI window: the topbar over a wall of tiles (the mockup's mode tiles),
 * where Mesh UI drew its sidebar. Both draw the theme's own colours, which is
 * why they set inline styles.
 */
import type { CSSProperties } from "react";

import { getSeriesForAppearance, getThemeColorsForAppearance, type ThemeAppearance, type ThemeDefinition } from "~/lib/themePalettes";
import { cn } from "~/lib/utils";

export type PreviewColors = Readonly<{
  canvas: string;
  surface: string;
  border: string;
  accent: string;
  messageAction: string;
  seriesGreen: string;
}>;

export function previewColors(theme: ThemeDefinition, mode: ThemeAppearance): PreviewColors {
  const colors = getThemeColorsForAppearance(theme, mode);
  const series = getSeriesForAppearance(theme, mode);
  return {
    canvas: colors.canvas,
    surface: colors.surface,
    border: colors.border,
    accent: colors.accent,
    messageAction: colors.messageAction,
    seriesGreen: series.green,
  };
}

/** T3 Code's THEME_PREVIEW_RENDER_SPECS. */
const SPECS = {
  light: { base: "#ffffff", accentAt: "72% 22%", actionAt: "18% 82%", accentMid: 72 },
  dark: { base: "#09090b", accentAt: "28% 78%", actionAt: "82% 18%", accentMid: 62 },
} as const;

function circleStyle(colors: PreviewColors, mode: ThemeAppearance): CSSProperties {
  const spec = SPECS[mode];
  return {
    backgroundColor: `color-mix(in oklab, ${colors.canvas} 80%, ${spec.base})`,
    backgroundImage: [
      `radial-gradient(circle at ${spec.accentAt} in oklab, ${colors.accent} 0%, color-mix(in oklab, ${colors.accent} ${spec.accentMid}%, transparent) 28%, transparent 58%)`,
      `radial-gradient(circle at ${spec.actionAt} in oklab, color-mix(in oklab, ${colors.messageAction} 45%, transparent) 0%, transparent 55%)`,
    ].join(", "),
    filter: "blur(3px)",
    transform: "scale(1.1)",
  };
}

const EDGE = {
  light: "inset 0 0 0 1px rgb(0 0 0 / 0.10), 0 1px 2px rgb(0 0 0 / 0.08)",
  dark: "inset 0 0 0 1px rgb(255 255 255 / 0.14), 0 1px 2px rgb(0 0 0 / 0.18)",
} as const;

export function ThemePreviewCircle({ colors, mode, className }: { colors: PreviewColors; mode: ThemeAppearance; className?: string }) {
  return (
    <span aria-hidden className={cn("relative block size-14 shrink-0 overflow-hidden rounded-full border-2 border-background", className)} style={{ boxShadow: EDGE[mode] }}>
      <span className="absolute inset-0 rounded-full" style={circleStyle(colors, mode)} />
    </span>
  );
}

const TILES = [0, 1, 2, 3, 4, 5];

function WireframePane({ colors, clip }: { colors: PreviewColors; clip?: "left" | "right" }) {
  const line = "rgb(127 127 127 / 0.25)";
  return (
    <span
      className="absolute inset-0"
      style={
        clip && {
          clipPath:
            clip === "left" ? "polygon(0 0, calc(50% - 1px) 0, calc(50% - 1px) 100%, 0 100%)" : "polygon(calc(50% + 1px) 0, 100% 0, 100% 100%, calc(50% + 1px) 100%)",
        }
      }
    >
      <span className="absolute inset-0" style={{ backgroundColor: colors.canvas }} />
      {/* The topbar: the brand mark, a crumb and a search field. */}
      <span className="absolute inset-x-0 top-0 h-[16%]" style={{ boxShadow: `inset 0 -1px 0 ${colors.border}` }} />
      <span className="absolute left-[4%] top-[5%] h-[6%] w-[6%] rounded-sm" style={{ backgroundColor: colors.accent }} />
      <span className="absolute left-[13%] top-[6%] h-[4%] w-[18%] rounded-sm" style={{ backgroundColor: line }} />
      <span className="absolute right-[4%] top-[4.5%] h-[7%] w-[22%] rounded-sm" style={{ backgroundColor: colors.surface, boxShadow: `inset 0 0 0 1px ${colors.border}` }} />
      {/* The wall: six tiles, one with a live dot. */}
      <span className="absolute inset-x-[4%] top-[22%] bottom-[6%] grid grid-cols-3 grid-rows-2 gap-[3%]">
        {TILES.map((i) => (
          <span key={i} className="relative rounded-[3px]" style={{ backgroundColor: colors.surface, boxShadow: `inset 0 0 0 1px ${colors.border}` }}>
            {i === 0 && <span className="absolute bottom-[14%] left-[10%] size-[5px] rounded-full" style={{ backgroundColor: colors.seriesGreen }} />}
            {i === 4 && <span className="absolute right-[10%] top-[14%] h-[18%] w-[30%] rounded-sm" style={{ backgroundColor: colors.messageAction }} />}
          </span>
        ))}
      </span>
    </span>
  );
}

/** A tiny window in the theme's colours; two panes split down the middle for "System". */
export function ThemeWireframe({ panes, className }: { panes: ReadonlyArray<{ colors: PreviewColors; clip?: "left" | "right" }>; className?: string }) {
  return (
    <span aria-hidden className={cn("relative block w-full overflow-hidden rounded-lg border border-border/60", className)}>
      {panes.map((pane) => (
        <WireframePane key={pane.clip ?? "pane"} colors={pane.colors} clip={pane.clip} />
      ))}
    </span>
  );
}
