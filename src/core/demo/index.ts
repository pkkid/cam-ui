/**
 * The demo backend entry: in-memory invented cameras behind the `Backend`
 * interface, and a demo `StreamServer` over the same world. Hosts create the
 * pair together so writes show in stream status:
 *
 *   const backend = createDemoBackend();
 *   const streams = createDemoStreams(backend);
 */

export { createDemoBackend, DEMO_BRAND, type DemoBackend, type DemoBackendOptions, type DemoExtrasView, isDemoBackend } from "./backend";
export { createDemoStreams, DEMO_CLIPS, DEMO_PATH, type DemoStreamsOptions, type RealStreamServer } from "./streams";
export { DEMO_ACCOUNT, DEMO_IDS } from "./fixtures";
export { isScenarioName, SCENARIO_NAMES, SCENARIOS, type ScenarioName } from "./scenario";
export { SCENE_IDS, type SceneId, sceneDataUrl, sceneSvg } from "./scenes";
