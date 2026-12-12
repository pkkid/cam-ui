import { Bell } from "lucide-react";
import type { CameraView } from "../../../../../../core/model";
import type { ControlRow } from "../../ControlsSection";
import type { QuickControlState } from "../QuickControls";
import type { Category } from "../search";
import { AlertsPage } from "./AlertsPage";

export function alertsCategory(camera: CameraView, rows: ControlRow[], quick?: QuickControlState): Category[] {
  const controls = rows.filter(row => row.key === "notifications" && !quick?.notifications.hidden);
  const smoke = !quick?.smokeAlarm?.hidden && (camera.capabilities.includes("smoke_alarm") || camera.settings.smokeAlarm != null);
  const co = !quick?.coAlarm?.hidden && (camera.capabilities.includes("co_alarm") || camera.settings.coAlarm != null);
  if (!controls.length && !smoke && !co) return [];
  const alarms = smoke && co ? "Smoke and CO alarm sounds" : smoke ? "Smoke alarm sound" : co ? "CO alarm sound" : "";
  return [{
    id: "alerts", title: controls.length ? "Notifications" : "Alarm sounds", icon: Bell, controls, Page: AlertsPage,
    description: [controls.length && "Push alerts", alarms].filter(Boolean).join(" · "),
    keywords: [controls.length && "notify phone", controls.length && camera.ruleTypes?.length && "manage",
      co && "carbon monoxide", alarms && "recognition listen"].filter(Boolean).join(" "),
  }];
}
