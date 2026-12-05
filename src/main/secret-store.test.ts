/**
 * Host tests (docs/testing.md): the safeStorage SecretStore with a fake
 * safeStorage whose backend can be switched, and the config paths. Ported
 * from Mesh UI, with one section per brand.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configPaths, resolveConfigDir } from "./paths";
import { createSecretStore, keychainName, type SafeStorageLike, storageKind } from "./secret-store";

/** Invented secrets: what a brand section looks like, never real values. */
const WYZE = { accessToken: "at-0123456789abcdef-SECRET", refreshToken: "rt-fedcba9876543210-SECRET", keys: { cam1: { enr: "enr-SECRET" } } };
const OTHER = { password: "rtsp-pass-SECRET" };
const SECRET_TEXT = ["at-0123456789abcdef-SECRET", "rt-fedcba9876543210-SECRET", "enr-SECRET", "rtsp-pass-SECRET"];

type FakeBackend = "keychain" | "gnome_libsecret" | "kwallet6" | "basic_text" | "unknown" | "unavailable";

const xor = (buf: Uint8Array) => Buffer.from(buf.map((b) => b ^ 0x5a));
const seal = (plain: string) => Buffer.concat([Buffer.from("ENC2"), xor(Buffer.from(plain, "utf8"))]);
/** Ciphertext under an older key: still decrypts, and asks for a re-encrypt when `rotate` is set. */
const sealOld = (plain: string) => Buffer.concat([Buffer.from("ENC1"), xor(Buffer.from(plain, "utf8"))]);

/**
 * A stand-in for Electron's async safeStorage. "Encryption" is reversible
 * but never plaintext.
 */
function fakeSafeStorage(initial: FakeBackend) {
  let backend = initial;
  const calls = { encrypt: 0 };
  const fake: SafeStorageLike & { use(b: FakeBackend): void; rotate: boolean; failEncrypt: boolean; calls: typeof calls } = {
    use: (b) => {
      backend = b;
    },
    rotate: false,
    failEncrypt: false,
    calls,
    isAsyncEncryptionAvailable: async () => backend !== "unavailable",
    getSelectedStorageBackend: () => (backend === "keychain" || backend === "unavailable" ? "unknown" : backend),
    encryptStringAsync: async (plain) => {
      calls.encrypt++;
      if (backend === "unavailable" || fake.failEncrypt) throw new Error("Encryption is not available.");
      return seal(plain);
    },
    decryptStringAsync: async (buf) => {
      const tag = buf.subarray(0, 4).toString();
      if (tag !== "ENC1" && tag !== "ENC2") throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString.");
      return { result: xor(buf.subarray(4)).toString("utf8"), shouldReEncrypt: tag === "ENC1" && fake.rotate };
    },
  };
  return fake;
}

/** "keychain" means a platform with a real OS store and no Linux backend check. */
const platformFor = (b: FakeBackend): NodeJS.Platform => (b === "keychain" ? "darwin" : "linux");

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cam-ui-host-test-"));
  file = path.join(dir, "config", "session.json");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function store(b: FakeBackend) {
  const safe = fakeSafeStorage(b);
  const secrets = createSecretStore({ file, safeStorage: safe, platform: platformFor(b) });
  return { safe, secrets, wyze: secrets.forBrand("wyze"), other: secrets.forBrand("rtsp") };
}

const writeRaw = (body: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
};
const readRaw = () => JSON.parse(fs.readFileSync(file, "utf8")) as { v: number; brands: Record<string, string> };
const b64 = (buf: Buffer) => buf.toString("base64");

describe("SecretStore with a keychain", () => {
  it.each(["keychain", "gnome_libsecret", "kwallet6"] as const)("%s: saves encrypted, owner-only, and loads it back", async (b) => {
    const { wyze } = store(b);
    expect(await wyze.storage()).toBe("keychain");
    expect(await wyze.save(WYZE)).toBe("keychain");

    const raw = fs.readFileSync(file, "utf8");
    for (const s of SECRET_TEXT) expect(raw).not.toContain(s);
    expect(JSON.parse(raw)).toEqual({ v: 1, brands: { wyze: b64(seal(JSON.stringify(WYZE))) } });
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(file))).toEqual(["session.json"]);

    expect(await wyze.load()).toEqual(WYZE);
  });

  it("writes atomically, fixing a leftover temp file's loose mode", async () => {
    const { wyze } = store("keychain");
    const tmp = `${file}.${process.pid}.tmp`;
    writeRaw({ v: 1, brands: {} });
    fs.writeFileSync(tmp, "stale", { mode: 0o644 });
    await wyze.save(WYZE);
    expect(fs.existsSync(tmp)).toBe(false);
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(await wyze.load()).toEqual(WYZE);
  });

  it("rewrites a section under the new key when shouldReEncrypt is true", async () => {
    const { wyze, safe } = store("keychain");
    safe.rotate = true;
    writeRaw({ v: 1, brands: { wyze: b64(sealOld(JSON.stringify(WYZE))) } });
    expect(await wyze.load()).toEqual(WYZE);
    expect(readRaw().brands.wyze).toBe(b64(seal(JSON.stringify(WYZE))));
    expect(await wyze.load()).toEqual(WYZE);
  });

  it("still returns the section when the re-encrypt write fails, keeping the old one", async () => {
    const { wyze, safe } = store("keychain");
    safe.rotate = true;
    safe.failEncrypt = true;
    const old = b64(sealOld(JSON.stringify(WYZE)));
    writeRaw({ v: 1, brands: { wyze: old } });
    expect(await wyze.load()).toEqual(WYZE);
    expect(readRaw().brands.wyze).toBe(old);
  });

  it("returns null with no file", async () => {
    expect(await store("keychain").wyze.load()).toBeNull();
  });

  it("names the keychain per OS", () => {
    expect(keychainName(fakeSafeStorage("keychain"), "darwin")).toBe("macOS Keychain");
    expect(keychainName(fakeSafeStorage("keychain"), "win32")).toBe("Windows DPAPI");
    expect(keychainName(fakeSafeStorage("gnome_libsecret"), "linux")).toBe("GNOME Keyring");
    expect(keychainName(fakeSafeStorage("kwallet6"), "linux")).toBe("KWallet");
    expect(keychainName(fakeSafeStorage("basic_text"), "linux")).toBeNull();
    expect(keychainName(fakeSafeStorage("unknown"), "linux")).toBeNull();
  });
});

describe("SecretStore sections per brand", () => {
  it("keeps each brand's section apart: save, load and clear touch only their own", async () => {
    const { wyze, other } = store("keychain");
    expect(await other.load()).toBeNull();
    await wyze.save(WYZE);
    await other.save(OTHER);
    expect(Object.keys(readRaw().brands).sort()).toEqual(["rtsp", "wyze"]);
    expect(await wyze.load()).toEqual(WYZE);
    expect(await other.load()).toEqual(OTHER);

    await other.clear();
    expect(Object.keys(readRaw().brands)).toEqual(["wyze"]);
    expect(await other.load()).toBeNull();
    expect(await wyze.load()).toEqual(WYZE);

    // The last section going deletes the file.
    await wyze.clear();
    expect(fs.existsSync(file)).toBe(false);
    await expect(wyze.clear()).resolves.toBeUndefined();
  });

  it("two brands saving at once both land", async () => {
    const { wyze, other } = store("keychain");
    await Promise.all([wyze.save(WYZE), other.save(OTHER), wyze.save({ ...WYZE, n: 2 })]);
    expect(await wyze.load()).toEqual({ ...WYZE, n: 2 });
    expect(await other.load()).toEqual(OTHER);
  });

  it("a section that will not decrypt is removed, and the other brand's stays", async () => {
    const { wyze, other } = store("keychain");
    await other.save(OTHER);
    const brands = readRaw().brands;
    writeRaw({ v: 1, brands: { ...brands, wyze: b64(Buffer.from("garbage")) } });
    expect(await wyze.load()).toBeNull();
    expect(Object.keys(readRaw().brands)).toEqual(["rtsp"]);
    expect(await other.load()).toEqual(OTHER);
  });

  it.each([
    ["plaintext object", { accessToken: "at-0123456789abcdef-SECRET" }],
    ["plaintext JSON text, base64", b64(Buffer.from(JSON.stringify(WYZE)))],
    ["empty", ""],
    ["a number", 7],
    ["encrypted, but not a JSON object", b64(seal('"just a string"'))],
    ["encrypted, but not JSON", b64(seal("at=0123"))],
  ])("a %s section is removed on load", async (_name, section) => {
    const { wyze, other } = store("keychain");
    await other.save(OTHER);
    writeRaw({ v: 1, brands: { ...readRaw().brands, wyze: section } });
    expect(await wyze.load()).toBeNull();
    expect(readRaw().brands).not.toHaveProperty("wyze");
    expect(await other.load()).toEqual(OTHER);
  });
});

describe.each(["basic_text", "unknown", "unavailable"] as const)("SecretStore without a real keychain (%s)", (b) => {
  it("reports memory and writes nothing", async () => {
    const { wyze, safe } = store(b);
    expect(await storageKind(safe, "linux")).toBe("memory");
    expect(await wyze.storage()).toBe("memory");
    expect(await wyze.save(WYZE)).toBe("memory");
    expect(fs.existsSync(file)).toBe(false);
    expect(safe.calls.encrypt).toBe(0);
  });

  it("deletes an existing session file on save and on load", async () => {
    const { wyze } = store(b);
    const body = { v: 1, brands: { wyze: b64(seal(JSON.stringify(WYZE))) } };
    writeRaw(body);
    expect(await wyze.load()).toBeNull();
    expect(fs.existsSync(file)).toBe(false);

    writeRaw(body);
    await wyze.save(WYZE);
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe("SecretStore when async encryption is unavailable", () => {
  it.each(["darwin", "win32", "linux"] as const)("%s: never encrypts or writes, and drops an existing file", async (platform) => {
    const safe = fakeSafeStorage("unavailable");
    const wyze = createSecretStore({ file, safeStorage: safe, platform }).forBrand("wyze");
    expect(await wyze.storage()).toBe("memory");
    expect(await wyze.save(WYZE)).toBe("memory");
    expect(fs.existsSync(file)).toBe(false);
    writeRaw({ v: 1, brands: { wyze: b64(seal(JSON.stringify(WYZE))) } });
    expect(await wyze.load()).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
    expect(safe.calls.encrypt).toBe(0);
  });

  it("treats a rejected availability check as memory", async () => {
    const safe = fakeSafeStorage("keychain");
    safe.isAsyncEncryptionAvailable = () => Promise.reject(new Error("no keychain"));
    const wyze = createSecretStore({ file, safeStorage: safe, platform: "darwin" }).forBrand("wyze");
    expect(await wyze.save(WYZE)).toBe("memory");
    expect(fs.existsSync(file)).toBe(false);
    expect(safe.calls.encrypt).toBe(0);
  });
});

describe("SecretStore drops files it cannot trust", () => {
  it.each([
    ["plaintext secrets", { accessToken: "at-0123456789abcdef-SECRET" }],
    ["plaintext brands", { brands: { wyze: WYZE } }],
    ["unversioned", { brands: { wyze: b64(seal(JSON.stringify(WYZE))) } }],
    ["a future version", { v: 2, brands: {} }],
    ["brands not an object", { v: 1, brands: "wyze" }],
    ["not JSON", "accessToken=at-0123456789abcdef-SECRET"],
    ["a JSON array", "[]"],
  ])("%s: deleted on load", async (_name, body) => {
    const { wyze } = store("keychain");
    writeRaw(body);
    expect(await wyze.load()).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
  });

  it("a file saved while a keychain existed is deleted once it is gone", async () => {
    const { wyze, safe } = store("gnome_libsecret");
    await wyze.save(WYZE);
    safe.use("basic_text");
    expect(await wyze.load()).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe("paths", () => {
  it("uses a lowercase cam-ui dir under appData unless overridden", () => {
    const appData = path.join(dir, "AppData");
    expect(resolveConfigDir({ appData, userDataSwitch: "", env: {} })).toBe(path.join(appData, "cam-ui"));
    expect(resolveConfigDir({ appData, userDataSwitch: path.join(dir, "x"), env: {} })).toBe(path.join(dir, "x"));
    expect(resolveConfigDir({ appData, userDataSwitch: "", env: { CAM_UI_USER_DATA_DIR: path.join(dir, "y") } })).toBe(path.join(dir, "y"));
    // The switch wins over the variable.
    expect(resolveConfigDir({ appData, userDataSwitch: path.join(dir, "x"), env: { CAM_UI_USER_DATA_DIR: path.join(dir, "y") } })).toBe(path.join(dir, "x"));
    const p = configPaths(path.join(dir, "c"));
    expect(p.session).toBe(path.join(dir, "c", "session.json"));
    expect(p.settings).toBe(path.join(dir, "c", "settings.json"));
    expect(p.windowState).toBe(path.join(dir, "c", "window-state.json"));
    expect(p.cliSessionData).toBe(path.join(dir, "c", "cli"));
  });
});
