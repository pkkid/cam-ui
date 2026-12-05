/**
 * The host `SecretStore` over Electron `safeStorage`
 * (docs/architecture/security.md#secret-storage), ported from Mesh UI with one
 * section per brand.
 *
 * - Secrets are saved only when a real OS keychain encrypts them: Keychain
 *   on macOS, DPAPI on Windows, libsecret or KWallet on Linux. Linux
 *   `basic_text` (a key hardcoded into Chromium) and `unknown` count as no
 *   keychain. Without one, secrets stay in the backend's memory until quit;
 *   there is no plaintext fallback.
 * - `session.json` is `{ v: 1, brands: { <brand>: <base64 ciphertext> } }`.
 *   Each brand's section is its own JSON object, encrypted on its own, so a
 *   brand reads, writes and clears only its section.
 * - It uses the async `safeStorage` API (the sync calls are deprecated in
 *   Electron 45). When decrypting says `shouldReEncrypt` (a rotated or
 *   stronger key) the section is written again.
 * - On load, a file that is not this format (plaintext, unversioned, not
 *   JSON) is deleted, and so is any file once the keychain is gone. A
 *   section that is not encrypted text, fails to decrypt, or does not
 *   decrypt to a JSON object is removed; the other brands' sections stay.
 * - Writes are atomic (temp file plus rename) and owner-only (0600), and
 *   serialised within the store so two brands saving at once never lose
 *   each other's section.
 *
 * `safeStorage` is injected so tests can swap in a fake backend.
 */

import fs from "node:fs";
import path from "node:path";
import type { BrandSecrets, SecretStore } from "../core/backend";
import type { BrandId, SessionStorageKind } from "../core/model";

/** The parts of Electron's `safeStorage` this store uses. */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  /** Linux only in Electron. */
  getSelectedStorageBackend?(): string;
  encryptStringAsync(plain: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

export type SecretStoreOptions = {
  /** Path of session.json. */
  file: string;
  safeStorage: SafeStorageLike;
  platform: NodeJS.Platform;
};

type SessionFile = { v: 1; brands: Record<string, string> };

/** Linux backends that do not protect the data. */
const INSECURE_LINUX_BACKENDS = new Set(["basic_text", "unknown"]);

/** True when the Linux backend is one that does not protect the data. */
function insecureLinuxBackend(safeStorage: SafeStorageLike, platform: NodeJS.Platform): boolean {
  return platform === "linux" && INSECURE_LINUX_BACKENDS.has(safeStorage.getSelectedStorageBackend?.() ?? "unknown");
}

/** "keychain" when a save would persist, else "memory". Valid after app ready. */
export async function storageKind(safeStorage: SafeStorageLike, platform: NodeJS.Platform): Promise<SessionStorageKind> {
  let available: boolean;
  try {
    available = await safeStorage.isAsyncEncryptionAvailable();
  } catch {
    available = false;
  }
  if (!available || insecureLinuxBackend(safeStorage, platform)) return "memory";
  return "keychain";
}

/**
 * The keychain's user-facing name, or null for a Linux backend that is no
 * keychain. Sync, so it does not check availability: About shows it only
 * when `auth.status` reports `keychain`, which `storageKind` decides.
 */
export function keychainName(safeStorage: SafeStorageLike, platform: NodeJS.Platform): string | null {
  if (insecureLinuxBackend(safeStorage, platform)) return null;
  if (platform === "darwin") return "macOS Keychain";
  if (platform === "win32") return "Windows DPAPI";
  const backend = safeStorage.getSelectedStorageBackend?.() ?? "";
  if (backend === "gnome_libsecret") return "GNOME Keyring";
  if (backend.startsWith("kwallet")) return "KWallet";
  return "System keychain";
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function createSecretStore({ file, safeStorage, platform }: SecretStoreOptions): SecretStore {
  const storage = () => storageKind(safeStorage, platform);
  const removeFile = () => fs.rmSync(file, { force: true });

  /** One file operation at a time, so read-modify-write never races. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };

  /** The file's sections, or null when there is no file. Deletes a file it cannot trust. */
  const readSections = (): Record<string, string> | null => {
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      removeFile();
      return null;
    }
    if (!isPlainObject(parsed) || parsed.v !== 1 || !isPlainObject(parsed.brands)) {
      removeFile();
      return null;
    }
    return parsed.brands as Record<string, string>;
  };

  /** Writes the sections, or deletes the file when none are left. */
  const writeSections = (brands: Record<string, string>): void => {
    if (Object.keys(brands).length === 0) {
      removeFile();
      return;
    }
    const body: SessionFile = { v: 1, brands };
    writeFileAtomic(file, JSON.stringify(body));
  };

  const dropSection = (brand: BrandId): void => {
    const brands = readSections();
    if (!brands || !Object.hasOwn(brands, brand)) return;
    const { [brand]: _gone, ...rest } = brands;
    writeSections(rest);
  };

  const saveSection = async (brand: BrandId, data: Record<string, unknown>): Promise<SessionStorageKind> => {
    if ((await storage()) !== "keychain") {
      removeFile();
      return "memory";
    }
    const sealed = (await safeStorage.encryptStringAsync(JSON.stringify(data))).toString("base64");
    writeSections({ ...(readSections() ?? {}), [brand]: sealed });
    return "keychain";
  };

  const loadSection = async (brand: BrandId): Promise<Record<string, unknown> | null> => {
    const brands = readSections();
    if (!brands) return null;
    if ((await storage()) !== "keychain") {
      // Saved while a keychain existed, or never encrypted by one: either way, untrusted now.
      removeFile();
      return null;
    }
    if (!Object.hasOwn(brands, brand)) return null;
    const sealed = brands[brand];
    if (typeof sealed !== "string" || !sealed) {
      dropSection(brand);
      return null;
    }
    let data: unknown;
    let reEncrypt: boolean;
    try {
      const out = await safeStorage.decryptStringAsync(Buffer.from(sealed, "base64"));
      data = JSON.parse(out.result);
      reEncrypt = out.shouldReEncrypt;
    } catch {
      dropSection(brand);
      return null;
    }
    if (!isPlainObject(data)) {
      dropSection(brand);
      return null;
    }
    if (reEncrypt) {
      try {
        await saveSection(brand, data);
      } catch {
        // The old section still holds the encrypted data; it is rewritten on the next load or save.
      }
    }
    return data;
  };

  return {
    forBrand(brand: BrandId): BrandSecrets {
      return {
        load: () => serial(() => loadSection(brand)),
        save: (data) => serial(() => saveSection(brand, data)),
        clear: () => serial(async () => dropSection(brand)),
        storage,
      };
    },
  };
}

/**
 * Temp file plus rename so a crash never leaves a half-written session.
 * chmod enforces owner-only access even if the temp file existed with looser
 * permissions. On Windows chmod is a no-op and per-user AppData ACLs protect
 * the file instead.
 */
function writeFileAtomic(target: string, data: string): void {
  const tmp = `${target}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}
