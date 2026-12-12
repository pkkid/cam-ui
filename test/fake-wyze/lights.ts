import { SETTINGS_MAC } from "./fixtures";
import type { FakeWyze } from "./server";

// An external controller gets a matching property echo. Neither fake lamp
// emits light. These property values are counterexamples, never mappings.
export const lamps = [
  { mac: SETTINGS_MAC.v4, kind: "spotlight", pid: "P1063", on: "2", off: "1" },
  { mac: SETTINGS_MAC.floodlight, kind: "floodlight", pid: "P1056", on: "1", off: "2" },
] as const;

export function echoOnly(fake: FakeWyze, lamp: typeof lamps[number], on: boolean) {
  fake.settings.change(lamp.mac, { [lamp.pid]: on ? lamp.on : lamp.off });
  return { acknowledged: true, echo: fake.propertiesOf(lamp.mac)[lamp.pid], illuminated: false };
}
