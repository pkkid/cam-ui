import { z } from "zod";
import { alerts } from "./camera-alerts";
import { detection } from "./camera-detection";
import { image } from "./camera-image";
import { lights } from "./camera-lights";

// Register each feature once. The query enum and backend reader types follow this list.
export const settingsSnapshot = z.discriminatedUnion("group", [alerts, detection, image, lights]);
export const settingsGroup = z.enum(settingsSnapshot.options.map((schema) => schema.shape.group.value));
export type SettingsGroup = z.infer<typeof settingsGroup>;
export type SettingsSnapshot<G extends SettingsGroup = SettingsGroup> = Extract<z.infer<typeof settingsSnapshot>, { group: G }>;
