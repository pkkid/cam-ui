import { DEMO_IDS, type DemoCamera } from "./fixtures";

/** Invented recognition profiles. No link to recording, push or the siren. */
export function registerAlarms(cameras: DemoCamera[]) {
  for (const { camera } of cameras) {
    if (camera.id === DEMO_IDS.driveway || camera.id === DEMO_IDS.backyard || camera.id === DEMO_IDS.garage) {
      camera.capabilities.push("smoke_alarm", "co_alarm");
      camera.settings.smokeAlarm = true;
      camera.settings.coAlarm = true;
    } else if (camera.id === DEMO_IDS.nursery) {
      camera.capabilities.push("smoke_alarm");
      camera.settings.smokeAlarm = false;
    }
  }
}
