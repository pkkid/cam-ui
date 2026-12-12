import type { DetectionFields } from "../../settings-groups/camera-detection";

// No qualified cloud or session routes. Keep the existing coupled motion read separate.
export const unknownDetection: DetectionFields = {
  motionSensitivity: { availability: "unknown" },
  soundSensitivity: { availability: "unknown" },
  motionTagging: { availability: "unknown" },
  motionWarning: { availability: "unknown" },
  warningSound: { availability: "unknown" },
};
