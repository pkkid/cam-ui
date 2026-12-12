import type { Camera } from "../../model";

// App instructions only. No verified chime or ring-specific route (settings-session.md).
export function doorbellGuidance(model: string): NonNullable<Camera["guidance"]>["doorbell"] {
  if (model === "WYZEDB3") return ["calls", "quick_responses"];
  if (model === "HL_DB2") return ["calls"];
}
