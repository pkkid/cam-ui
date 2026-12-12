import { Bell, Cctv, Grid3X3, HardDrive, Lightbulb, Move, ScanLine, SlidersHorizontal, type LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

import type { CameraView, SettingsGroup, StreamStatus } from "../../../../../core/model";
import { actionRows } from "../ActionsSection";
import { controlRows, type ControlRow } from "../ControlsSection";
import { imageCategory } from "./image/ImagePage";
import { detailRows } from "../DetailsSection";
import { Advanced } from "./Advanced";
import { detectionCategory } from "./detection";
import { Device, guidanceRows } from "./Device";
import { Lighting } from "./lights/Lighting";
import { playbackOptions } from "./Playback";
import { StoragePage } from "./storage";
import { ZonePage } from "./zone/ZonePage";
import { rulesCategory } from "./rules";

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
  const detection = detectionCategory(camera, rows, ScanLine);
  if (detection) categories.push(detection);
  if (camera.capabilities.includes("detection_zone")) categories.push({
    id: "zone", title: "Detection zone", icon: Grid3X3, Page: ZonePage,
    description: "Choose where motion is detected", keywords: "area grid squares mask",
  });
  categories.push(...rulesCategory(camera));
  add("alerts", "Notifications", Bell, ["notifications"], "notify");
  if (camera.capabilities.includes("sd_card")) categories.push({
    id: "storage", title: "microSD card", icon: HardDrive, Page: StoragePage,
    description: "Storage and local recording", keywords: "sd card space capacity free status recording mode continuous events only",
  });
  const outputs = rows.filter(row => row.key === "spotlight" || row.key === "floodlight");
  const policy = camera.capabilities.includes("light_policy");
  if (outputs.length || policy) categories.push({
    id: "lights", title: "Lighting", icon: Lightbulb,
    description: [...outputs.map(row => row.title), ...(policy ? ["brightness", "mode", "triggers"] : [])].join(", "),
    controls: outputs.map(row => ({ ...row, description: "Switch the light now." })),
    Page: policy ? Lighting : undefined,
    keywords: ["lamp", policy && "auto manual high low all motion", policy && camera.capabilities.includes("light_smart") && "smart events custom",
      policy && camera.capabilities.includes("ambient_light") && "ambient light"].filter(Boolean).join(" "),
  });
  if (canPan) categories.push({ id: "pan", title: "Pan & tilt", icon: Move, description: "Direction pad, home position", keywords: "ptz move motor" });
  const image = imageCategory(camera);
  if (image) categories.push(image);
  const { paths, quality } = playbackOptions(camera);
  const services = guidanceRows(camera, "advanced");
  const playback = [paths && "Stream path", quality && "Video quality", ...services.map(([title]) => title)].filter(Boolean);
  if (playback.length) categories.push({
    id: "advanced", title: "Advanced", icon: SlidersHorizontal, Page: Advanced,
    description: playback.join(", "),
    keywords: ["playback", ...(paths ?? []).map(p => p.label), ...(quality ?? []).map(q => q.label),
      services.length ? camera.guidance?.app : ""].join(" "),
  });
  const actions = actionRows(camera);
  const guidance = guidanceRows(camera, "device");
  categories.push({
    id: "device", title: "Device & access", icon: Cctv, Page: Device,
    description: ["Camera name", "details", camera.guidance?.topics.includes("sharing") && "sharing", actions.length && "actions"].filter(Boolean).join(", "),
    keywords: ["local rename wifi network", ...detailRows(camera, undefined).map(row => row.label),
      ...guidance.map(([title]) => title), guidance.length ? camera.guidance?.app : "", ...actions.map(row => row.label),
      actions.some(a => a.key === "off") ? "power" : ""].join(" "),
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
