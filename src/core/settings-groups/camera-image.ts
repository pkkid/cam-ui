import { choiceSetting, group, switchSetting } from "./field";

export const image = group("image", {
  nightVision: choiceSetting(["auto", "on", "off"]),
  statusLight: switchSetting,
  flipped: switchSetting,
  logo: switchSetting,
});
