import { group, switchSetting } from "./field";

export const detection = group("detection", {
  motionDetection: switchSetting,
});
