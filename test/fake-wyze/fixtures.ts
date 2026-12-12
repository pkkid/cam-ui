/**
 * Invented accounts and devices for the fake Wyze server. Nothing here is
 * real: MACs are locally administered (`02...`), addresses come from the
 * documentation range 192.0.2.0/24, and p2p ids, `enr` values and keys are
 * made up. Keys and types follow the read-only capture in
 * test/fixtures/wyze/ (checked 2026-12-05 and 2026-12-06, `shapes.test.ts`).
 *
 * The cameras cover every model Cam UI plays in M3 (TUTK on the LAN), one
 * camera Wyze only streams over WebRTC (unsupported in M3), an offline one,
 * one turned off, one whose P2P details are missing from the list (so the
 * backend has to ask `get_device_Info`), and two devices that are not cameras.
 */

import { readFileSync } from "node:fs";

export type FakeSecondFactor = "none" | "totp" | "sms";

export type FakeAccount = {
  email: string;
  /** Plain text here; the fake compares Wyze's hash of it. */
  password: string;
  keyId: string;
  apiKey: string;
  secondFactor: FakeSecondFactor;
  /** The code the second factor accepts. */
  code: string;
  userId: string;
  nickname: string;
  /** Read only, for `accountInfo`. */
  camPlus: boolean;
  /** Devices in this account, by MAC (see DEVICES). */
  devices: string[];
};

/**
 * `device_params` of one listed device, keys as the capture shows them
 * (test/fixtures/wyze/get_object_list.json). Optional so devices that are
 * not cameras can carry fewer.
 */
export type FakeDeviceParams = Partial<{
  accessory_switch: number;
  ai_notification_v2: number;
  audio_alarm_switch: number;
  battery_charging_status: string;
  camera_thumbnails: { thumbnails_ts: number; thumbnails_url: string };
  co_alarm_switch: number;
  comfort_standard_level: number;
  device_setting_channel: number;
  dongle_product_model: string;
  dongle_switch: number;
  /** 1 when the camera wants DTLS on its TUTK session. */
  dtls: number;
  electricity: string;
  humidity: string;
  ip: string;
  is_link_toy_car: number;
  is_temperature_humidity: string;
  main_device_dtls: number;
  motion_alarm_switch: number;
  /** Empty for a camera whose P2P details the list lacks. */
  p2p_id: string;
  p2p_type: number;
  power_saving_mode_switch: number;
  power_source: string;
  /** 1 on, 2 off (privacy mode). */
  power_switch: number;
  public_ip: string;
  records_event_switch: number;
  smoke_alarm_switch: number;
  ssid: string;
  temp_humi_room_type: number;
  temperature: string;
  spotlight_status: number;
}>;

/** What the fake returns for one device in `get_object_list`, keys as captured. */
export type FakeDevice = {
  binding_ts: number;
  binding_user_nickname: string;
  /** 1 online, 0 offline. */
  conn_state: number;
  conn_state_ts: number;
  device_params: FakeDeviceParams;
  /** Empty for a camera whose P2P details the list lacks. */
  enr: string;
  event_master_switch: number;
  firmware_ver: string;
  first_activation_ts: number;
  first_binding_ts: number;
  hardware_ver: string;
  is_in_auto: number;
  mac: string;
  nickname: string;
  parent_device_enr: string;
  parent_device_mac: string;
  product_model: string;
  product_model_logo_url: string;
  product_type: string;
  push_switch: number;
  timezone_gmt_offset: number;
  timezone_name: string;
  user_role: number;
};

/** One device's properties for `get_device_Info`, by id (`P1`, `P3`, ...). */
export type FakeProperties = Record<string, string>;

/** What a test expects of each invented device: the fake's answer key for M3.7. */
export type FakeExpectation = {
  mac: string;
  camera: boolean;
  /** Cam UI plays it in M3 (LAN TUTK). */
  supported: boolean;
};

const T0 = Date.UTC(2026, 10, 1, 12, 0, 0);

/** The fields every listed device carries. */
function device(mac: string, nickname: string, model: string, type: string, n: number, params: FakeDeviceParams): FakeDevice {
  return {
    binding_ts: T0 - 365 * 86_400_000,
    binding_user_nickname: "Plain Example",
    conn_state: 1,
    conn_state_ts: T0 - n * 60_000,
    device_params: params,
    enr: "",
    event_master_switch: 1,
    firmware_ver: `4.36.${n}.100`,
    first_activation_ts: T0 - 400 * 86_400_000,
    first_binding_ts: T0 - 400 * 86_400_000,
    hardware_ver: "0.0.0.0",
    is_in_auto: 0,
    mac,
    nickname,
    parent_device_enr: "",
    parent_device_mac: "",
    product_model: model,
    product_model_logo_url: "",
    product_type: type,
    push_switch: 1,
    timezone_gmt_offset: -5,
    timezone_name: "America/New_York",
    user_role: 1,
  };
}

function camera(
  mac: string,
  nickname: string,
  model: string,
  n: number,
  over: Partial<Omit<FakeDevice, "device_params">> & { params?: FakeDeviceParams } = {},
): FakeDevice {
  const { params, ...rest } = over;
  const nn = String(n).padStart(2, "0");
  return {
    ...device(mac, nickname, model, "Camera", n, {
      accessory_switch: 0,
      ai_notification_v2: 1,
      audio_alarm_switch: 0,
      battery_charging_status: "",
      camera_thumbnails: { thumbnails_ts: T0 - n * 1000, thumbnails_url: `https://fake-wyze.invalid/thumb/${n}.jpg` },
      co_alarm_switch: 0,
      comfort_standard_level: 0,
      device_setting_channel: 1,
      dongle_product_model: "",
      dongle_switch: 0,
      dtls: 1,
      electricity: "",
      humidity: "0",
      ip: `192.0.2.${10 + n}`,
      is_link_toy_car: 0,
      is_temperature_humidity: "0",
      main_device_dtls: 0,
      motion_alarm_switch: 1,
      p2p_id: `FAKEP2P${nn}ABCDEFGHJKLM`,
      p2p_type: 4,
      power_saving_mode_switch: 0,
      power_source: "1",
      power_switch: 1,
      public_ip: "198.51.100.1",
      records_event_switch: 1,
      smoke_alarm_switch: 0,
      ssid: "fake-ssid",
      temp_humi_room_type: 0,
      temperature: "0",
      spotlight_status: 0,
      ...params,
    }),
    enr: `fakeEnr${nn}xYz`,
    ...rest,
  };
}

export const DEVICES: readonly FakeDevice[] = [
  camera("02AA00000001", "Front porch", "WYZEDB3", 1),
  camera("02AA00000002", "Kitchen", "WYZE_CAKP2JFUS", 2),
  camera("02AA00000003", "Hallway", "HL_CAM4", 3),
  camera("02AA00000004", "Den", "WYZEC1-JZ", 4, { params: { dtls: 0 } }),
  camera("02AA00000005", "Stairs", "WYZECP1_JEF", 5),
  camera("02AA00000006", "Attic", "HL_PAN2", 6),
  // No P2P details in the list (empty strings): the backend asks per camera.
  camera("02AA00000007", "Nursery", "HL_PAN3", 7, { enr: "", params: { p2p_id: "" } }),
  camera("02AA00000008", "Patio", "HL_CFL2", 8),
  camera("02AA00000009", "Driveway", "HL_DB2", 9),
  camera("02AA0000000A", "Office", "HL_CAM3P", 10, { params: { power_switch: 2 } }),
  camera("02AA0000000B", "Garage", "WYZE_CAKP2JFUS", 11, { conn_state: 0 }),
  // A Gwell model (Video Doorbell Pro): listed, not supported (no evidence it is on KVS).
  camera("02AA0000000C", "Gate", "GW_BE1", 12, { enr: "", params: { ip: "192.0.2.22", p2p_id: "", dtls: 0 } }),
  // Not cameras: kept out of the camera list.
  { ...device("02AA0000000D", "Lamp", "WLPP1CFH", "Plug", 13, { power_switch: 1 }), firmware_ver: "1.2.0.1" },
  { ...device("02AA0000000E", "Back door lock", "YD.LO1", "Lock", 14, {}), firmware_ver: "1.0.0" },
];

/**
 * The camera the fake makes unreachable on TUTK when started with
 * `unreachable: true` (server.ts; the paths e2e and `pnpm dev:fake`):
 * Kitchen, a Cam v3, which also offers WebRTC, so after five failed TUTK
 * tries the engine moves it to the fake KVS peer.
 */
export const UNREACHABLE_MAC = "02AA00000002";

export const EXPECTATIONS: readonly FakeExpectation[] = DEVICES.map((d) => ({
  mac: d.mac,
  camera: d.product_type === "Camera",
  supported: d.product_type === "Camera" && d.product_model !== "GW_BE1",
}));

/**
 * A camera's P2P details as `get_device_Info` answers them (top-level
 * `p2p_id`, `enr`, `ip`, `dtls`), also for cameras the list lacks them for.
 * Named for the call it used to stand for; `get_iotc_info` itself answers
 * an error (see server.ts).
 */
export function iotcInfo(d: FakeDevice): { p2p_id: string; enr: string; ip: string | null; dtls: number } {
  const n = Number.parseInt(d.mac.slice(-2), 16);
  return {
    p2p_id: d.device_params.p2p_id || `FAKEP2P${String(n).padStart(2, "0")}NOPQRSTUVWXY`,
    enr: d.enr || `fakeEnr${String(n).padStart(2, "0")}iotc`,
    ip: d.device_params.ip ?? null,
    dtls: d.device_params.dtls ?? 1,
  };
}

/**
 * Every property id the capture (2026-12-06, test/fixtures/wyze/properties.json)
 * shows for a model, with the first camera's small values. Where the capture
 * kept only a type, the value here is invented in that form: "" for
 * `string:empty`, digits for `string:digits`, a word for `string`. The
 * shapes test checks the ids and forms match the capture for every camera.
 */
const CAPTURED_PROPERTIES: Readonly<Record<string, FakeProperties>> = {
  HL_CAM4: {
    P1: "1", P2: "0", P3: "1", P4: "1", P5: "1", P18: "1", P20: "2", P21: "0", P30: "1",
    P1001: "1", P1002: "0", P1003: "0", P1004: "0", P1005: "1", P1006: "0", P1007: "0", P1008: "0", P1010: "1",
    P1013: "49", P1014: "0", P1015: "0", P1017: "0", P1018: "1", P1019: "0", P1020: "0", P1021: "1", P1022: "0",
    P1033: "0", P1035: "0", P1047: "1", P1048: "1", P1049: "2", P1050: "20261101", P1056: "2", P1060: "1",
    P1061: "0", P1063: "2", P1067: "255", P1068: "3", P1069: "1", P1070: "30", P1071: "1", P1072: "7",
    P1074: "", P1075: "0", P1076: "0", P1077: "1", P1078: "fake", P1079: "0", P1080: "", P1081: "",
    P1622: "fake", P1623: "fake", P3000: "0",
  },
  WYZE_CAKP2JFUS: {
    P1: "1", P2: "0", P3: "1", P4: "1", P5: "1", P18: "1", P19: "0", P20: "2", P30: "0",
    P1001: "1", P1002: "0", P1003: "0", P1004: "0", P1005: "1", P1006: "0", P1007: "0", P1008: "0", P1010: "1",
    P1014: "0", P1015: "0", P1017: "0", P1018: "1", P1019: "1", P1020: "1", P1021: "1", P1022: "0",
    P1033: "0", P1035: "0", P1047: "1", P1048: "1", P1049: "2", P1050: "20261101", P1056: "2", P1073: "fake",
    P1074: "", P1301: "0", P1306: "1", P1307: "1", P1308: "1", P1309: "0", P1310: "300", P1311: "0",
    P1312: "0", P1901: "0", P3000: "0",
  },
};

/** The accessory property (`P1056`) beyond the captured two models: the floodlight camera. */
const ACCESSORY_MODELS = new Set(["HL_CFL2"]);

/**
 * Properties for `get_device_Info`. The captured models (`HL_CAM4`,
 * `WYZE_CAKP2JFUS`) carry every id the capture shows; the rest carry only
 * what Cam UI maps (src/core/brands/wyze/properties.ts). On top, per
 * device: `P1` notifications, `P3` power (kept in step with
 * `power_switch`), `P5` online, `P1001` and `P1047` motion detection,
 * `P1048` sound, `P1049` siren (1 on, 2 off), `P1056` the accessory or
 * floodlight (1 on, 2 off), and on `HL_CAM4` `P1063` the spotlight (2 on,
 * 1 off, from the capture). The fake applies `set_property` and
 * `run_action` to its own copy.
 */
export function properties(d: FakeDevice): FakeProperties {
  const n = Number.parseInt(d.mac.slice(-2), 16);
  const motion = n % 4 ? "1" : "0";
  const props: FakeProperties = {
    ...CAPTURED_PROPERTIES[d.product_model],
    P1: n % 2 ? "1" : "0",
    P3: d.device_params.power_switch === 2 ? "0" : "1",
    P5: d.conn_state === 1 ? "1" : "0",
    P1001: motion,
    P1047: motion,
    P1048: "1",
  };
  if (ACCESSORY_MODELS.has(d.product_model)) props.P1056 = "2";
  return props;
}

/**
 * One event as the fake's `get_event_list` answers it, keys as the capture
 * shows them (test/fixtures/wyze/get_event_list.*.json, 2026-12-06).
 * `device_id` is the MAC. `file_list` holds paths on the fake's own origin
 * (`/media/...`); the server adds its origin and a signature, so each URL
 * looks signed and short-lived like Wyze's.
 */
export type FakeEvent = {
  thumbnail_only: boolean;
  event_id: string;
  device_id: string;
  device_model: string;
  event_value: string;
  /** Epoch ms. */
  event_ts: number;
  file_list: { type: number; url: string }[];
  event_resources: { resource_type: string; resource_version: number; begin_time: number; end_time: number };
  event_params: Record<string, never>;
  tag_list: number[];
  read_state: number;
};

/**
 * Events for one camera: one per captured tag (103, 102, 101), all with the
 * captured `event_value` "13", for every camera that is online and on, none
 * for the rest. The first has a thumbnail and two clips (`type` 1, 2 and 3,
 * as `HL_CAM4` showed), the second a thumbnail only (as `WYZE_CAKP2JFUS`
 * showed), the third a thumbnail and one clip. Times are relative to `now`,
 * the fake's start time (`eventsAt`), so ids stay the same for its life;
 * `begin_time` and `end_time` are epoch ms 10 to 30 seconds apart (the
 * capture kept only their type).
 */
export function events(d: FakeDevice, now: number): FakeEvent[] {
  if (d.product_type !== "Camera" || d.conn_state !== 1 || d.device_params.power_switch === 2) return [];
  const n = Number.parseInt(d.mac.slice(-2), 16);
  const id = (k: number) => `fe${d.mac.slice(-4).toLowerCase()}${String(k).padStart(4, "0")}`;
  const one = (k: number, minutesAgo: number, tag: number, files: number[], lengthSec: number): FakeEvent => {
    const ts = now - minutesAgo * 60_000;
    const ext = (type: number) => (type === 1 ? "jpg" : "mp4");
    return {
      thumbnail_only: !files.some((t) => t !== 1),
      event_id: id(k),
      device_id: d.mac,
      device_model: d.product_model,
      event_value: "13",
      event_ts: ts,
      file_list: files.map((type) => ({ type, url: `/media/${id(k)}-${type}.${ext(type)}` })),
      event_resources: { resource_type: "fake", resource_version: 1, begin_time: ts, end_time: ts + lengthSec * 1000 },
      event_params: {},
      tag_list: [tag],
      read_state: 0,
    };
  };
  return [one(1, 10 + n, 103, [1, 2, 3], 12), one(2, 60 + n, 102, [1], 10), one(3, 120 + n, 101, [1, 2], 30)];
}

/**
 * The media the fake serves, real files so the Events player decodes frames
 * (M5.11's e2e): the demo's Front door event clip and event-thumbnail.jpg, a
 * 320x180 frame of it (`ffmpeg -ss 1 -i front-door.mp4 -frames:v 1 -vf
 * scale=320:180 -q:v 8 -map_metadata -1`). The invented `porch` scene; never a camera's picture.
 */
export const FAKE_MEDIA: { readonly jpg: Uint8Array; readonly mp4: Uint8Array } = {
  jpg: new Uint8Array(readFileSync(new URL("./event-thumbnail.jpg", import.meta.url))),
  mp4: new Uint8Array(readFileSync(new URL("../fixtures/demo/events/front-door.mp4", import.meta.url))),
};

const ALL = DEVICES.map((d) => d.mac);

export const ACCOUNTS: readonly FakeAccount[] = [
  {
    email: "plain@example.com",
    password: "fake-password-plain",
    keyId: "fake-keyid-00000000-plain",
    apiKey: "fake-apikey-plain-0123456789abcdef",
    secondFactor: "none",
    code: "",
    userId: "fake-user-plain",
    nickname: "Plain Example",
    camPlus: false,
    devices: ALL,
  },
  {
    email: "totp@example.com",
    password: "fake-password-totp",
    keyId: "fake-keyid-11111111-totp",
    apiKey: "fake-apikey-totp-0123456789abcdef",
    secondFactor: "totp",
    code: "123456",
    userId: "fake-user-totp",
    nickname: "Totp Example",
    camPlus: true,
    devices: ALL,
  },
  {
    email: "sms@example.com",
    password: "fake-password-sms",
    keyId: "fake-keyid-22222222-sms",
    apiKey: "fake-apikey-sms-0123456789abcdef",
    secondFactor: "sms",
    code: "654321",
    userId: "fake-user-sms",
    nickname: "Sms Example",
    camPlus: false,
    devices: ALL,
  },
  {
    email: "empty@example.com",
    password: "fake-password-empty",
    keyId: "fake-keyid-33333333-empty",
    apiKey: "fake-apikey-empty-0123456789abcdef",
    secondFactor: "none",
    code: "",
    userId: "fake-user-empty",
    nickname: "Empty Example",
    camPlus: false,
    devices: [],
  },
];

/** The account tests use by default. */
export const PLAIN = ACCOUNTS[0] as FakeAccount;
export const TOTP = ACCOUNTS[1] as FakeAccount;
export const SMS = ACCOUNTS[2] as FakeAccount;
export const EMPTY = ACCOUNTS[3] as FakeAccount;

/** Opt in so the capture and playback suites keep their original device lists. */
export const SETTINGS_MAC = {
  v4: "02AA00000003",
  pan: "02AA00000007",
  doorbell: "02AA00000009",
  floodlight: "02AA00000008",
  limited: "02AA0000000F",
} as const;

export function settingsFixtures() {
  const macs: string[] = Object.values(SETTINGS_MAC);
  const devices = structuredClone(DEVICES.filter((d) => macs.includes(d.mac)));
  devices.push(camera(SETTINGS_MAC.limited, "Shared", "HL_CAM4", 15));
  const accounts = [PLAIN, TOTP, SMS].map((a) => ({ ...a, devices: [...macs] }));
  accounts.push({ ...EMPTY, devices: [] });
  return { accounts, devices, readOnlyCamera: SETTINGS_MAC.limited };
}
