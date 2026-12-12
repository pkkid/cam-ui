import { Video } from "lucide-react";
import type { CameraView } from "../../../../../../core/model";
import type { Category } from "../search";
import { typeNames } from "./choices";
import { RulesPage } from "./RulesPage";

export function rulesCategory(camera: CameraView): Category[] {
  if (!camera.ruleTypes?.length) return [];
  return [{
    id: "rules", title: "Event recording", icon: Video, description: "Motion, sound, smart events",
    keywords: ["rules customize all events notify recording preferences", camera.guidance ? "schedule automations" : "", ...camera.ruleTypes.map(t => typeNames[t])].join(" "),
    Page: RulesPage,
  }];
}
