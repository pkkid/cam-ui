import { expect, it } from "vitest";
import { imageCapabilities } from "../../settings-groups/camera-image";
import { WYZE_CAPABILITIES } from "./backend";
import { modelCapabilities, WYZE_MODELS } from "./models";

it("keeps every unverified image and recording control off real camera profiles", () => {
  for (const capability of Object.values(imageCapabilities)) {
    expect(WYZE_CAPABILITIES).not.toContain(capability);
    for (const model of Object.keys(WYZE_MODELS)) {
      expect(modelCapabilities(model).capabilities, model).not.toContain(capability);
    }
  }
});
