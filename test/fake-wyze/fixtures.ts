/**
 * Invented accounts and devices for the fake Wyze server. Nothing here is
 * real: MACs are locally administered (`02...`), addresses come from the
 * documentation range 192.0.2.0/24, and p2p ids, `enr` values and keys are
 * made up. Shapes follow docs/wyze-api/endpoints.md until the read-only
 * capture (M3.11) checks them.
 *
 * The cameras cover every model Cam UI plays in M3 (TUTK on the LAN), one
 * camera Wyze only streams over WebRTC (unsupported in M3), an offline one,
 * one turned off, one whose P2P details are missing from the list (so the
 * backend has to call `get_iotc_info`), and two devices that are not cameras.
 */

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

/** What the fake returns for one device in `get_object_list`. */
export type FakeDevice = {
  mac: string;
  nickname: string;
  product_model: string;
  product_type: string;
  firmware_ver: string;
  hardware_ver: string;
  /** 1 online, 0 offline. */
  conn_state: number;
  conn_state_last_changed_time: number;
  push_switch: number;
  /** Absent for a camera whose P2P details only come from `get_iotc_info`. */
  p2p_id?: string;
  enr?: string;
  p2p_type: number;
  parent_device_mac: string;
  user_role: number;
  binding_ts: number;
  device_params: {
    ip?: string;
    /** 1 when the camera wants DTLS on its TUTK session. */
    dtls?: number;
    /** 1 on, 2 off (privacy mode). */
    power_switch?: number;
    camera_thumbnails?: { thumbnails_url: string; thumbnails_ts: number };
  };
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

function camera(
  mac: string,
  nickname: string,
  model: string,
  n: number,
  over: Partial<FakeDevice> & { params?: Partial<FakeDevice["device_params"]> } = {},
): FakeDevice {
  const { params, ...rest } = over;
  return {
    mac,
    nickname,
    product_model: model,
    product_type: "Camera",
    firmware_ver: `4.36.${n}.100`,
    hardware_ver: "0.0.0.0",
    conn_state: 1,
    conn_state_last_changed_time: T0 - n * 60_000,
    push_switch: 1,
    p2p_id: `FAKEP2P${String(n).padStart(2, "0")}ABCDEFGHJKLM`,
    enr: `fakeEnr${String(n).padStart(2, "0")}xYz`,
    p2p_type: 4,
    parent_device_mac: "",
    user_role: 1,
    binding_ts: T0 - 365 * 86_400_000,
    device_params: {
      ip: `192.0.2.${10 + n}`,
      dtls: 1,
      power_switch: 1,
      camera_thumbnails: { thumbnails_url: `https://fake-wyze.invalid/thumb/${n}.jpg`, thumbnails_ts: T0 - n * 1000 },
      ...params,
    },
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
  // No P2P details in the list: the backend asks get_iotc_info.
  camera("02AA00000007", "Nursery", "HL_PAN3", 7, { p2p_id: undefined, enr: undefined }),
  camera("02AA00000008", "Patio", "HL_CFL2", 8),
  camera("02AA00000009", "Driveway", "HL_DB2", 9),
  camera("02AA0000000A", "Office", "HL_CAM3P", 10, { params: { power_switch: 2 } }),
  camera("02AA0000000B", "Garage", "WYZE_CAKP2JFUS", 11, { conn_state: 0 }),
  // WebRTC (KVS) only: listed, not supported in M3.
  camera("02AA0000000C", "Gate", "GW_BE1", 12, { p2p_id: undefined, enr: undefined, params: { ip: "192.0.2.22", dtls: undefined } }),
  // Not cameras: kept out of the camera list.
  {
    mac: "02AA0000000D",
    nickname: "Lamp",
    product_model: "WLPP1CFH",
    product_type: "Plug",
    firmware_ver: "1.2.0.1",
    hardware_ver: "0.0.0.0",
    conn_state: 1,
    conn_state_last_changed_time: T0,
    push_switch: 1,
    p2p_type: 0,
    parent_device_mac: "",
    user_role: 1,
    binding_ts: T0,
    device_params: { power_switch: 1 },
  },
  {
    mac: "02AA0000000E",
    nickname: "Back door lock",
    product_model: "YD.LO1",
    product_type: "Lock",
    firmware_ver: "1.0.0",
    hardware_ver: "0.0.0.0",
    conn_state: 1,
    conn_state_last_changed_time: T0,
    push_switch: 1,
    p2p_type: 0,
    parent_device_mac: "",
    user_role: 1,
    binding_ts: T0,
    device_params: {},
  },
];

export const EXPECTATIONS: readonly FakeExpectation[] = DEVICES.map((d) => ({
  mac: d.mac,
  camera: d.product_type === "Camera",
  supported: d.product_type === "Camera" && d.product_model !== "GW_BE1",
}));

/** P2P details `get_iotc_info` answers, for every camera (the list may lack them). */
export function iotcInfo(d: FakeDevice): { p2p_id: string; enr: string; ip: string | null; dtls: number } {
  const n = Number.parseInt(d.mac.slice(-2), 16);
  return {
    p2p_id: d.p2p_id ?? `FAKEP2P${String(n).padStart(2, "0")}NOPQRSTUVWXY`,
    enr: d.enr ?? `fakeEnr${String(n).padStart(2, "0")}iotc`,
    ip: d.device_params.ip ?? null,
    dtls: d.device_params.dtls ?? 1,
  };
}

/** Properties for `get_device_Info` (ids from endpoints.md): status light, night vision, flips, motion detection. */
export function properties(d: FakeDevice): FakeProperties {
  const n = Number.parseInt(d.mac.slice(-2), 16);
  return {
    P1: n % 2 ? "1" : "2",
    P3: ["3", "1", "2"][n % 3] as string,
    P6: "0",
    P7: "0",
    P13: n % 4 ? "1" : "0",
  };
}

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
