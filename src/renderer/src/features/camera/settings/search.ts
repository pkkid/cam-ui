import { Bell, Cctv, Lightbulb, Moon, Move, ScanLine, type LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

import type { CameraView, SettingsGroup, StreamStatus } from "../../../../../core/model";
import { actionRows } from "../ActionsSection";
import { controlRows, type ControlRow } from "../ControlsSection";
import { detailRows } from "../DetailsSection";

export type Destination = SettingsGroup | "pan" | "device" | "advanced";

export type SettingsPageProps = {
  camera: CameraView;
  stream: StreamStatus | undefined;
  /** Absent destinations have no link. */
  link: (id: Destination) => (() => void) | undefined;
  /** Portal target inside the playing picture. Null without live video. */
  overlay: HTMLElement | null;
};

export type Category = {
  id: Destination;
  title: string;
  icon: LucideIcon;
  description: string;
  keywords?: string;
  controls?: ControlRow[];
  Page?: ComponentType<SettingsPageProps>;
};

// Register only what this camera actually offers. Search uses the same
// filtered rows as the pages, so hidden features cannot leave hits behind.
export function cameraCategories(camera: CameraView, canPan: boolean): Category[] {
  const rows = controlRows(camera);
  const categories: Category[] = [];
  function add(id: SettingsGroup, title: string, icon: LucideIcon, keys: ControlRow["key"][], keywords: string) {
    const controls = rows.filter(row => keys.includes(row.key));
    if (!controls.length) return;
    const description = id === "alerts" ? "Push alerts on your phone" : controls.map(row => row.title).join(", ");
    categories.push({ id, title, icon, description, keywords, controls });
  }
  add("detection", "Detection", ScanLine, ["motionDetection"], "events");
  add("alerts", "Notifications", Bell, ["notifications"], "notify");
  add("lights", "Lighting", Lightbulb, ["spotlight", "floodlight"], "lamp");
  if (canPan) categories.push({ id: "pan", title: "Pan & tilt", icon: Move, description: "Direction pad, home position", keywords: "ptz move motor" });
  add("image", "Image", Moon, ["nightVision", "statusLight", "flipped", "logo"],
    [rows.some(r => r.key === "flipped") && "rotate 180 upside down", rows.some(r => r.key === "logo") && "watermark"].filter(Boolean).join(" "));
  const actions = actionRows(camera);
  categories.push({
    id: "device", title: "Device details", icon: Cctv,
    description: actions.length ? "Camera info, stream and actions" : "Camera info and stream",
    keywords: [...detailRows(camera, undefined).map(row => row.label), ...actions.map(row => row.label), "wifi network", actions.some(a => a.key === "off") ? "power" : ""].join(" "),
  });
  return categories;
}

export function searchCategories(categories: readonly Category[], query: string): Category[] {
  const words = query.trim().toLowerCase().split(/\s+/);
  return categories.filter(({ title, description, keywords }) => {
    const text = [title, description, keywords].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
}
