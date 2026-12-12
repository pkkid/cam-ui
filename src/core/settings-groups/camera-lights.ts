import { group, switchSetting } from "./field";

export const lights = group("lights", {
  spotlight: switchSetting,
  floodlight: switchSetting,
});
