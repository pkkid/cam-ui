/**
 * Exposes `window.cam` to the renderer. Minimal until M1.3 adds the bridge
 * (`execute`, `commands`, `on`), built in src/main/ipc.ts next to the main
 * side of the same channels.
 */
import { contextBridge } from "electron";

contextBridge.exposeInMainWorld("cam", { platform: process.platform });
