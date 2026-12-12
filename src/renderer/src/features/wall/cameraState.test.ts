import { describe, expect, it } from "vitest";

import { demoEngine } from "../../../../core/commands/testkit";
import { createDemoBackend, createDemoStreams, DEMO_IDS } from "../../../../core/demo";
import { LIVE_EVENT_MS } from "../../../../core/demo/backend";
import { CAMERA_STATES, type CameraState, type CameraView, type EventView, type StreamStatus } from "../../../../core/model";
import { EVENT_LIST_PARAMS } from "~/lib/events";
import { pathChoiceLabel, pathChoices } from "../settings/logic";
import {
  CLOUD_PATH,
  inMotion,
  lookWithEvents,
  MOTION_MS,
  motionTimes,
  OFFLINE_REASONS,
  offlineReason,
  pathName,
  pathReason,
  pathRouteText,
  retryingLook,
  ROUTE_NAMES,
  stateOf,
  streamBadge,
  streamPlace,
  tileLook,
  tryPathFor,
  tryPathLabel,
  wallSubtitle,
  withMotion,
} from "./cameraState";

const NOW = Date.parse("2026-12-04T16:42:07Z");
const iso = (ms: number) => new Date(ms).toISOString();

const camera = (over: Partial<CameraView> = {}): CameraView =>
  ({
    id: "demo:1",
    brand: "demo",
    name: "Front door",
    displayName: "Front door",
    localName: null,
    model: "X",
    modelName: "Doorbell v2",
    firmware: null,
    online: true,
    on: true,
    lanIp: null,
    signalDbm: null,
    capabilities: [],
    settings: { motionDetection: null, notifications: null, nightVision: null, statusLight: null, flipped: null },
    path: { preferred: null, override: null },
    thumbnailAt: null,
    state: "live",
    hidden: false,
    group: null,
    order: null,
    ...over,
  }) as CameraView;

const stream = (over: Partial<StreamStatus> = {}): StreamStatus => ({
  camera: "demo:1",
  state: "live",
  path: "tutk",
  route: "lan",
  codec: "h264",
  width: 1920,
  height: 1080,
  fps: 20,
  kbps: 1400,
  viewers: 1,
  since: iso(NOW - 3_600_000),
  lastError: null,
  ...over,
});

describe("tile look per state", () => {
  it("maps every camera state to a word, a picture and at most one action", () => {
    for (const state of CAMERA_STATES) {
      const look = tileLook(camera({ state }), undefined, NOW);
      expect(look.state).toBe(state);
      expect(look.label.startsWith("Front door, ")).toBe(true);
      // A state either has a picture or a watermark, never both.
      expect(look.picture === "none").toBe(look.watermark !== null);
      expect(look.picture === "dim").toBe(look.overlay !== null);
    }
  });

  it("shows live video, and Motion for 30 seconds after an event", () => {
    expect(tileLook(camera(), undefined, NOW)).toMatchObject({ look: "live", picture: "live", motion: false, action: null });
    const recent = camera({ thumbnailAt: iso(NOW - 5_000) });
    expect(tileLook(recent, undefined, NOW)).toMatchObject({ look: "motion", motion: true, picture: "live", label: "Front door, live, motion" });
    expect(tileLook(recent, undefined, NOW - 5_000 + MOTION_MS)).toMatchObject({ motion: false, look: "live" });
    // Motion never shows on a camera that is not live.
    expect(tileLook(camera({ state: "offline", thumbnailAt: iso(NOW - 5_000) }), undefined, NOW).motion).toBe(false);
  });

  it("dims the last frame under Connecting and Reconnecting", () => {
    expect(tileLook(camera({ state: "connecting" }), undefined, NOW)).toMatchObject({ look: "connecting", picture: "dim", overlay: "Connecting…" });
    expect(tileLook(camera({ state: "reconnecting" }), undefined, NOW)).toMatchObject({ look: "reconnecting", picture: "dim", overlay: "Reconnecting…" });
  });

  it("shows Offline with when it was last seen and Retry", () => {
    const look = tileLook(camera({ state: "offline", online: false }), stream({ state: "offline", since: iso(NOW - 2 * 3_600_000) }), NOW);
    expect(look.watermark).toEqual({ icon: "offline", title: "Offline", detail: "Last seen 2h ago", reason: null });
    expect(look.action).toBe("retry");
    expect(tileLook(camera({ state: "offline" }), undefined, NOW).watermark?.detail).toBeNull();
  });

  it("distinguishes a failed stream from a camera reported offline", () => {
    const look = tileLook(camera(), stream({ state: "offline", path: "webrtc",
      lastError: { code: "timeout", at: iso(NOW), message: "" } }), NOW);
    expect(look.watermark).toMatchObject({ title: "No video", reason: "The cloud stream timed out." });
    expect(look.label).toBe("Front door, no video");
    expect(look.action).toBe("retry");
  });

  it("says why an offline camera failed, in fixed words per code and cause", () => {
    const at = iso(NOW);
    const reasonOf = (lastError: StreamStatus["lastError"]) => tileLook(camera({ state: "offline" }), stream({ state: "offline", lastError }), NOW).watermark?.reason;
    expect(reasonOf({ code: "timeout", message: "The stream failed.", at })).toBe("The camera did not answer on your network.");
    expect(reasonOf({ code: "auth", message: "The stream failed.", at })).toBe("The camera did not accept its connection keys.");
    expect(reasonOf({ code: "timeout", message: "x", at, cause: "media_probe" })).toContain("Camera answered");
    expect(reasonOf({ code: "timeout", message: "x", at, cause: "video_stopped" })).toContain("stopped sending video");
    expect(reasonOf({ code: "stream_error", message: "x", at, cause: "stale_ip" })).toBe("LAN connection timed out. The camera address is unchanged.");
    expect(reasonOf({ code: "stream_error", message: "x", at, cause: "gave_up" })).toBe("The stream server stopped after repeated crashes.");
    expect(reasonOf({ code: "stream_error", message: "x", at })).toBe("The stream could not start.");
    expect(reasonOf({ code: "camera_offline", message: "Garage stopped answering.", at })).toBe("The camera stopped answering.");
    // Anything else gets the plain words; the message (which could carry brand text) never shows.
    expect(reasonOf({ code: "brand_thing", message: "wyze://192.0.2.10 enr=s3cr3t", at })).toBe(OFFLINE_REASONS.stream_error);
    expect(reasonOf(null)).toBeNull();
    expect(offlineReason(undefined)).toBeNull();
    for (const words of Object.values(OFFLINE_REASONS)) expect(words).not.toMatch(/\d+\.\d+\.\d+|wyze|\u2014/i);
  });

  it("shows Connecting at once while Retry runs, and leaves other states alone", () => {
    const offline = tileLook(camera({ state: "offline" }), stream({ state: "offline" }), NOW);
    expect(retryingLook(offline, "Front door")).toMatchObject({ state: "connecting", look: "connecting", picture: "dim", overlay: "Connecting…", watermark: null, action: null, label: "Front door, connecting" });
    const off = tileLook(camera({ state: "off" }), stream({ state: "off" }), NOW);
    expect(retryingLook(off, "Front door")).toBe(off);
  });

  it("shows Camera off with since when and Turn on", () => {
    const look = tileLook(camera({ state: "off" }), stream({ state: "off", since: iso(NOW - 40 * 60_000) }), NOW);
    expect(look.watermark).toEqual({ icon: "off", title: "Camera off", detail: "Turned off 40m ago" });
    expect(look.action).toBe("turn_on");
  });

  it("names the model when it is not supported, and waits for the cloud", () => {
    expect(tileLook(camera({ state: "unsupported" }), undefined, NOW).watermark).toMatchObject({ title: "Not supported", detail: "Doorbell v2 is not supported yet" });
    expect(tileLook(camera({ state: "needs_cloud" }), undefined, NOW)).toMatchObject({ look: "needs_cloud", watermark: { icon: "cloud" }, action: null });
  });

  it("tells a supported camera missing its connection details from one that is not supported", () => {
    const missing = camera({ state: "unsupported", path: { preferred: "tutk", override: null }, missingDetails: true });
    // Without core's flag (a model streamd cannot play, before the stream poll answers): not supported.
    expect(tileLook(camera({ state: "unsupported", path: { preferred: "tutk", override: null } }), undefined, NOW).watermark).toMatchObject({ title: "Not supported" });
    expect(tileLook(missing, undefined, NOW)).toMatchObject({
      look: "unsupported",
      picture: "none",
      watermark: { icon: "unsupported", title: "Missing connection details", detail: "Re-import cameras in Settings to fetch them" },
      label: "Front door, missing connection details",
    });
    // The stream server calling it unsupported (firmware it cannot play) is not missing details.
    expect(tileLook(missing, stream({ state: "unsupported" }), NOW).watermark).toMatchObject({ title: "Not supported" });
  });

  it("prefers the stream server's state over the camera list's", () => {
    expect(stateOf(camera({ state: "live" }), stream({ state: "reconnecting" }))).toBe("reconnecting");
    expect(stateOf(camera({ state: "off" }), undefined)).toBe("off");
  });

  it("ignores a motion time it cannot read or from the future", () => {
    expect(inMotion("nope", NOW)).toBe(false);
    expect(inMotion(iso(NOW + 60_000), NOW)).toBe(false);
    expect(inMotion(null, NOW)).toBe(false);
  });
});

describe("stream badge", () => {
  it("says the quality and the route", () => {
    expect(streamBadge(stream())).toBe("HD · LAN");
    expect(streamBadge(stream({ height: 360, route: "relay" }))).toBe("SD · Relay");
    expect(streamBadge(stream({ route: null }))).toBe("HD");
    expect(streamBadge(stream({ route: "direct" }))).toBe("HD · Direct");
  });

  it("says Cloud for a camera on the cloud path, whatever its route", () => {
    for (const route of ["lan", "direct", "relay", null] as const) expect(streamBadge(stream({ path: "webrtc", route }))).toBe("HD · Cloud");
    expect(streamBadge(stream({ path: "webrtc", height: 360 }))).toBe("SD · Cloud");
  });

  it("shows nothing while nothing plays", () => {
    expect(streamBadge(undefined)).toBeNull();
    expect(streamBadge(stream({ state: "connecting", height: null }))).toBeNull();
  });
});

describe("paths and routes in people's words", () => {
  it("names each path and route", () => {
    expect(pathName("tutk")).toBe("LAN");
    expect(pathName("webrtc")).toBe("Wyze cloud");
    expect(pathName("rtsp")).toBe("RTSP");
    expect(pathName("something_new")).toBe("something_new");
    expect(ROUTE_NAMES).toEqual({ lan: "LAN", direct: "Direct", relay: "Relay" });
    expect(CLOUD_PATH).toBe("webrtc");
  });

  it("puts the path then the route, leaving out a route that says nothing more", () => {
    expect(pathRouteText("tutk", "lan")).toBe("LAN");
    expect(pathRouteText("tutk", "relay")).toBe("LAN, relay");
    expect(pathRouteText("tutk", null)).toBe("LAN");
    expect(pathRouteText("webrtc", "direct")).toBe("Wyze cloud, direct");
    expect(pathRouteText("webrtc", "relay")).toBe("Wyze cloud, relay");
    expect(pathRouteText("webrtc", "lan")).toBe("Wyze cloud, LAN");
  });

  it("a one-word place for the badge and subtitle, none while nothing plays", () => {
    expect(streamPlace(stream())).toBe("LAN");
    expect(streamPlace(stream({ route: "relay" }))).toBe("Relay");
    expect(streamPlace(stream({ path: "webrtc", route: "direct" }))).toBe("Cloud");
    expect(streamPlace(stream({ state: "offline" }))).toBeNull();
  });

  it("says why the camera is on its path", () => {
    const tutk = camera({ path: { preferred: "tutk", override: null, offered: ["tutk", "webrtc"] } });
    expect(pathReason(tutk, stream({ path: "webrtc", reason: "fallback" }))).toBe("Switched to Wyze cloud after 2 failed LAN tries.");
    expect(pathReason(tutk, stream({ path: "webrtc", reason: "override" }))).toBe("Chosen in Settings, Cameras");
    expect(pathReason(tutk, stream({ reason: "model" }))).toBe("The usual path for Doorbell v2");
    // Kept while the camera is not playing: why it is on that path still holds.
    expect(pathReason(tutk, stream({ state: "offline", path: "webrtc", reason: "fallback" }))).toMatch(/^Switched to Wyze cloud/);
    expect(pathReason(tutk, stream())).toBeNull();
    expect(pathReason(tutk, undefined)).toBeNull();
  });
});

describe("Try Wyze cloud", () => {
  const offers = { capabilities: ["stream_path" as const], path: { preferred: "tutk", override: null, offered: ["tutk", "webrtc"] } };
  const offline = stream({ state: "offline", path: "tutk", route: null, height: null, lastError: { code: "timeout", message: "x", at: iso(NOW) } });

  it("shows on an offline camera that offers the cloud path and is not on it", () => {
    const look = tileLook(camera({ ...offers, state: "offline" }), offline, NOW);
    expect(look.action).toBe("retry");
    expect(look.tryPath).toEqual({ camera: "demo:1", path: "webrtc" });
    expect(tryPathLabel("webrtc")).toBe("Try Wyze cloud");
  });

  it("is hidden without stream_path, without the cloud path offered, when pinned to it or already on it, and when not offline", () => {
    expect(tryPathFor(camera({ ...offers, capabilities: [] }), offline)).toBeNull();
    expect(tryPathFor(camera({ ...offers, path: { preferred: "tutk", override: null, offered: ["tutk"] } }), offline)).toBeNull();
    expect(tryPathFor(camera({ ...offers, path: { preferred: "tutk", override: null } }), offline)).toBeNull();
    expect(tryPathFor(camera({ ...offers, path: { preferred: "tutk", override: "webrtc", offered: ["tutk", "webrtc"] } }), offline)).toBeNull();
    expect(tryPathFor(camera(offers), { ...offline, path: "webrtc" })).toBeNull();
    expect(tileLook(camera({ ...offers, state: "live" }), stream(), NOW).tryPath).toBeUndefined();
    // While Retry runs it is gone with the watermark.
    const look = tileLook(camera({ ...offers, state: "offline" }), offline, NOW);
    expect(retryingLook(look, "Front door").tryPath).toBeNull();
  });
});

describe("the Settings path choice", () => {
  it("lists Auto and each offered path, the cloud path noting the internet", () => {
    const choices = pathChoices(camera({ capabilities: ["stream_path"], path: { preferred: "tutk", override: null, offered: ["tutk", "webrtc"] } }));
    expect(choices).toEqual([
      { path: null, label: "Auto", note: "The usual path for this model" },
      { path: "tutk", label: "LAN", note: null },
      { path: "webrtc", label: "Wyze cloud", note: "Goes through the internet" },
    ]);
    expect(pathChoiceLabel(null)).toBe("Stream path: Auto");
    expect(pathChoiceLabel("webrtc")).toBe("Stream path: Wyze cloud");
  });

  it("is hidden for a camera without stream_path, and is just Auto when nothing is offered", () => {
    expect(pathChoices(camera({ path: { preferred: "tutk", override: null, offered: ["tutk", "webrtc"] } }))).toBeNull();
    expect(pathChoices(camera({ capabilities: ["stream_path"] }))?.map((c) => c.label)).toEqual(["Auto"]);
  });
});

describe("subtitle", () => {
  it("counts the cameras by state", () => {
    const states: CameraState[] = ["live", "live", "live", "live", "offline", "off"];
    expect(wallSubtitle(states, 6, null)).toBe("6 cameras · 4 live, 1 offline, 1 off");
    expect(wallSubtitle(["live"], 1, null)).toBe("1 camera · 1 live");
    expect(wallSubtitle([], 0, null)).toBe("0 cameras");
  });

  it("names the group and how many of the cameras are in it", () => {
    expect(wallSubtitle(["live", "live", "off", "live"], 6, "Outside")).toBe("4 of 6 cameras · Outside");
  });
});

describe("on the demo cameras", () => {
  it("shows every state in the states scenario, and the Shed as video only", async () => {
    const backend = createDemoBackend({ scenario: "states" });
    const streams = createDemoStreams(backend);
    const now = backend.world.now();
    const cams = await backend.cameras();
    const status = await streams.status();
    const looks = cams.map((c) => {
      const s = status.find((x) => x.camera === c.id);
      const view = camera({ ...c, displayName: c.name, state: s?.state ?? "connecting" });
      return [c.id, tileLook(view, s, now)] as const;
    });
    const byId = Object.fromEntries(looks);
    expect(byId[DEMO_IDS.frontDoor]?.look).toBe("motion");
    expect(byId[DEMO_IDS.driveway]?.look).toBe("reconnecting");
    expect(byId[DEMO_IDS.backyard]?.look).toBe("connecting");
    expect(byId[DEMO_IDS.nursery]?.look).toBe("needs_cloud");
    expect(byId[DEMO_IDS.garage]?.look).toBe("offline");
    expect(byId[DEMO_IDS.livingRoom]?.look).toBe("off");
    expect(byId[DEMO_IDS.shed]?.look).toBe("unsupported");
    const shed = cams.find((c) => c.id === DEMO_IDS.shed);
    expect(shed?.capabilities.includes("snapshot")).toBe(false);
    expect(shed?.capabilities.includes("spotlight")).toBe(false);
  });
});

describe("Motion from events", () => {
  const ev = (camera: string, at: number, type: EventView["type"] = "motion"): EventView => ({ id: `${camera}-${at}`, camera, at: iso(at), type, durationSec: 10, hasClip: true, name: camera });

  it("takes each camera's newest motion or person event, never a sound", () => {
    const times = motionTimes([ev("a", NOW - 1_000, "sound"), ev("a", NOW - 2_000, "person"), ev("a", NOW - 9_000), ev("b", NOW - 1_000, "pet")]);
    expect(times.get("a")).toBe(iso(NOW - 2_000));
    expect(times.has("b")).toBe(false);
  });

  it("replaces the tile's motion: on for 30 s after the event, off for an older one, and only while live", () => {
    const live = tileLook(camera({ thumbnailAt: iso(NOW - 2_000) }), undefined, NOW);
    expect(withMotion(live, "Front door", iso(NOW - 2_000), NOW)).toMatchObject({ motion: true, look: "motion", label: "Front door, live, motion" });
    // An old event wins over a fresh thumbnail: the wall reads events, not thumbnailAt.
    expect(withMotion(live, "Front door", iso(NOW - MOTION_MS - 1), NOW)).toMatchObject({ motion: false, look: "live", label: "Front door, live" });
    expect(withMotion(live, "Front door", null, NOW).motion).toBe(false);
    const off = tileLook(camera({ state: "off" }), undefined, NOW);
    expect(withMotion(off, "Front door", iso(NOW - 2_000), NOW)).toBe(off);
  });

  it("gives the Camera view the wall's Motion: from the camera's own events, never from thumbnailAt", () => {
    const door = camera({ thumbnailAt: iso(NOW - 2_000) });
    // A fresh thumbnail alone is not Motion any more.
    expect(lookWithEvents(door, undefined, [], NOW)).toMatchObject({ motion: false, look: "live", label: "Front door, live" });
    expect(lookWithEvents(door, undefined, [ev("demo:1", NOW - 2_000, "person")], NOW)).toMatchObject({ motion: true, look: "motion", label: "Front door, live, motion" });
    // Another camera's event and a sound do not count.
    expect(lookWithEvents(door, undefined, [ev("demo:2", NOW - 2_000), ev("demo:1", NOW - 1_000, "sound")], NOW).motion).toBe(false);
    expect(lookWithEvents(door, undefined, [ev("demo:1", NOW - MOTION_MS - 1)], NOW).motion).toBe(false);
    expect(lookWithEvents(camera({ state: "offline" }), undefined, [ev("demo:1", NOW - 2_000)], NOW).motion).toBe(false);
  });

  it("on demo, shows Motion for 30 s after a new Front door event and not for the old ones", async () => {
    let now = NOW;
    const clock = () => now;
    const engine = demoEngine({ backend: createDemoBackend({ clock }), clock });
    const read = async () => {
      const res = await engine.execute<EventView[]>("event.list", EVENT_LIST_PARAMS, { fresh: true });
      if (!res.ok) throw new Error(res.error.message);
      return motionTimes(res.result);
    };
    const door = camera({ id: DEMO_IDS.frontDoor });
    const look = (times: Map<string, string>) => withMotion(tileLook(door, undefined, now), "Front door", times.get(DEMO_IDS.frontDoor), now);

    // The fixtures' events are all older than 30 s: no Motion anywhere.
    const before = await read();
    expect(before.size).toBeGreaterThan(0);
    expect([...before.values()].some((at) => inMotion(at, now))).toBe(false);
    expect(look(before).motion).toBe(false);

    // The demo's next live event arrives; read a few seconds after it.
    now += LIVE_EVENT_MS + 1;
    const after = await read();
    const at = Date.parse(after.get(DEMO_IDS.frontDoor) ?? "");
    expect(at).toBeGreaterThan(Date.parse(before.get(DEMO_IDS.frontDoor) ?? ""));
    now = at + 5_000;
    expect(look(after).motion).toBe(true);
    now = at + MOTION_MS;
    expect(look(after).motion).toBe(false);
  });
});
