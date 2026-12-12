import { Move } from "lucide-react";
import type { CameraView } from "../../../../../../core/model";
import type { Category } from "../search";
import { PanPage } from "./PanPage";

export function panCategory({ capabilities: caps }: CameraView, canPan: boolean): Category[] {
  const controls = [
    caps.includes("ptz_tracking") && "Tracking",
    caps.includes("ptz_scan") && caps.includes("detection_zone") && "Pan Scan",
    caps.includes("ptz_waypoints") && "Waypoints",
    caps.includes("ptz_home_position") && "Home position",
    caps.includes("ptz_speed") && "Rotation speed",
    caps.includes("ptz_reset") && "Reset position",
  ].filter(Boolean);
  if (!canPan && !controls.length) return [];
  return [{
    id: "pan", title: "Pan & tilt", icon: Move,
    description: controls.length ? controls.slice(0, 3).join(", ") : "Direction pad, home position",
    keywords: ["ptz motor", ...controls, canPan && "move direction pad home", caps.includes("ptz_tracking") && "track motion"].filter(Boolean).join(" "),
    Page: controls.length ? PanPage : undefined,
  }];
}
