/**
 * Every command area, one line each, kept in alphabetical order. Each area
 * file exports `commands: AnyCommand[]`; the registry flattens them.
 *
 *   export { commands as camera } from "./camera";
 *
 * Registration file: one-line edits by anyone.
 */

export { commands as account } from "./account";
export { commands as app } from "./app";
export { commands as appDemo } from "./app-demo";
export { commands as auth } from "./auth";
export { commands as camera } from "./camera";
export { commands as cameraAlerts } from "./camera-alerts";
export { commands as cameraDetection } from "./camera-detection";
export { commands as cameraDoorbell } from "./camera-doorbell";
export { commands as cameraFormat } from "./camera-format";
export { commands as cameraImage } from "./camera-image";
export { commands as cameraLights } from "./camera-lights";
export { commands as cameraPan } from "./camera-pan";
export { commands as cameraRules } from "./camera-rules";
export { commands as cameraSettings } from "./camera-settings";
export { commands as cameraStorage } from "./camera-storage";
export { commands as cameraZone } from "./camera-zone";
export { commands as demo } from "./demo";
export { commands as event } from "./event";
export { commands as media } from "../media";
export { commands as ptz } from "./ptz";
export { commands as snapshot } from "./snapshot";
export { commands as stream } from "./stream";
