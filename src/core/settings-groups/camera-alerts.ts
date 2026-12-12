import { group, switchSetting } from "./field";

export const alerts = group("alerts", {
  notifications: switchSetting,
});
