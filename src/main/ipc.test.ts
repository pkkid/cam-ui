/**
 * Host tests for the `window.cam` bridge (src/main/ipc.ts), driven end to
 * end through a fake IPC pair that clones and records every payload crossing
 * it, as Electron does. Proves that no payload can carry a token or a
 * `StreamSource`, even from a command that tries to return one. Ported from
 * Mesh UI's bridge tests.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Backend } from "../core/backend";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine } from "../core/engine";
import type { HostEvent, StreamSource } from "../core/model";
import { defineCommand } from "../core/spec";
import { IPC } from "../shared/types";
import { microphoneGate, allowPermission, caughtKey, createCamBridge, type IpcMainLike, type IpcRendererLike, type KeyInput, type SenderEvent, registerIpc, secretField } from "./ipc";
import { createSecretStore, type SafeStorageLike } from "./secret-store";

const ACCESS = "at-0123456789abcdef-SECRET";
const ENR = "enr-abcdef-SECRET";
const SOURCE_URL = `wyze://192.0.2.10?uid=P2PSECRET&enr=${ENR}&mac=AA:BB:CC:00:11:22`;
const SECRET_TEXT = [ACCESS, ENR, "P2PSECRET", "wyze://"];

const APP_URL = "file:///app/renderer/index.html";

/** A reversible, never-plaintext stand-in for a real keychain. */
const fakeKeychain: SafeStorageLike = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (plain) => Buffer.from(Buffer.from(plain).map((b) => b ^ 0x5a)),
  decryptStringAsync: async (buf) => ({ result: Buffer.from(buf.map((b) => b ^ 0x5a)).toString(), shouldReEncrypt: false }),
};

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cam-ui-ipc-test-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Connects registerIpc to createCamBridge, cloning and recording every payload like Electron does. */
function fakeIpc() {
  const payloads: unknown[] = [];
  const handlers = new Map<string, (e: SenderEvent, ...a: unknown[]) => unknown>();
  const listeners = new Map<string, (e: { senderFrame: { url: string } }, ...a: unknown[]) => void>();
  const rendererListeners = new Map<string, Set<(e: unknown, ...a: unknown[]) => void>>();
  let senderUrl = APP_URL;
  const record = <T>(v: T): T => {
    const copy = structuredClone(v);
    payloads.push(copy);
    return copy;
  };

  const main: IpcMainLike = {
    handle: (c, fn) => void handlers.set(c, fn as never),
    on: (c, fn) => void listeners.set(c, fn as never),
    removeHandler: (c) => void handlers.delete(c),
    removeAllListeners: (c) => void listeners.delete(c),
  };
  const renderer: IpcRendererLike = {
    invoke: async (c, ...args) => {
      const fn = handlers.get(c);
      if (!fn) throw new Error(`No handler registered for '${c}'`);
      return record(await fn({ senderFrame: { url: senderUrl } }, ...record(args)));
    },
    send: (c, ...args) => listeners.get(c)?.({ senderFrame: { url: senderUrl } }, ...record(args)),
    on: (c, fn) => {
      const set = rendererListeners.get(c) ?? new Set();
      set.add(fn);
      rendererListeners.set(c, set);
    },
    removeListener: (c, fn) => rendererListeners.get(c)?.delete(fn),
  };
  const broadcast = (c: string, event: unknown) => {
    for (const fn of rendererListeners.get(c) ?? []) fn({}, record(event));
  };
  return { main, renderer, broadcast, payloads, handlers, listeners, setSender: (u: string) => (senderUrl = u) };
}

let counted = 0;

/**
 * A bridge over an engine whose brand keeps its token and camera keys in the
 * SecretStore the way a real brand does, with test commands that try every
 * way to push a secret out.
 */
async function bridgeSetup() {
  counted = 0;
  const secrets = createSecretStore({ file: path.join(dir, "session.json"), safeStorage: fakeKeychain, platform: "darwin" }).forBrand("test");
  await secrets.save({ accessToken: ACCESS, cameras: { cam1: { enr: ENR } } });
  const source: StreamSource = { camera: "test:cam1", url: SOURCE_URL, path: null };
  const backend: Backend = {
    brand: "test",
    label: "Test",
    setup: { kind: "account", fields: [], secondFactor: false },
    capabilities: [],
    login: async () => ({ state: "signed_in" }),
    logout: async () => secrets.clear(),
    status: async () => ({ brand: "test", signedIn: true, pending: false, account: "al***@example.com", keyIdLast4: "WXYZ", since: null, storage: "keychain" }),
    cameras: async () => [],
    sources: async () => [source],
  };
  const app = (id: string, run: () => Promise<unknown>, effect: "query" | "write" | "disruptive" = "query", topic?: "cameras") =>
    defineCommand({ id, label: id, params: z.object({}), effect, scope: "app", ...(topic ? { topic } : {}), run });
  const engine = createEngine({
    backends: [backend],
    host: { configDir: dir, keychainName: "macOS Keychain" },
    commands: [
      app("auth.status", async () => [await backend.status()]),
      app("test.leak", async () => {
        throw new Error(`request failed with Authorization: Bearer ${(await secrets.load())?.accessToken}`);
      }),
      app("test.sources", () => backend.sources()),
      app("test.nested", async () => ({ cameras: [{ id: "test:cam1", stream: { ...source } }] })),
      app("test.token", async () => ({ ok: true, session: { access_token: (await secrets.load())?.accessToken } })),
      app("test.keys", async () => ({ cameras: (await secrets.load())?.cameras })),
      app("test.count", async () => ++counted, "query", "cameras"),
      app("test.reboot", async () => ({ done: true }), "disruptive"),
      defineCommand({
        id: "test.events",
        label: "Events",
        params: z.object({}),
        effect: "write",
        scope: "app",
        run: async (ctx) => {
          ctx.emit({ type: "session.changed", brand: "test", state: "signed_in", storage: "keychain" });
          // A buggy command emitting a secret: main must drop it.
          ctx.emit({ type: "demo.changed", demo: true, token: ACCESS } as unknown as HostEvent);
          ctx.emit({ type: "demo.changed", demo: true });
          return null;
        },
      }),
    ],
  });
  const ipc = fakeIpc();
  const titlebar: unknown[] = [];
  const withheld: string[] = [];
  const unregister = registerIpc(ipc.main, {
    engine,
    isAppUrl: (u) => u.startsWith("file:///app/renderer/"),
    broadcast: ipc.broadcast,
    setTitlebarColors: (c) => titlebar.push(c),
    onWithheld: (what, field) => withheld.push(`${what} ${field}`),
  });
  const cam = createCamBridge(ipc.renderer, "linux");
  return { cam, ipc, titlebar, withheld, unregister };
}

describe("queued demo format", () => {
  it.each(["same", "route", "wrong", "missing", "closed", "detached", "inaccessible", "replaced", "account"])(
    "checks the initiating frame at dispatch (%s)", async change => {
      const backend = createDemoBackend();
      const engine = createEngine({ backends: [backend] });
      const ipc = fakeIpc();
      registerIpc(ipc.main, { engine, isAppUrl: url => url.startsWith(APP_URL), broadcast: ipc.broadcast, setTitlebarColors: vi.fn() });
      const camera = DEMO_IDS.driveway;
      const route = (id: string) => APP_URL + "#/camera/" + encodeURIComponent(id);
      const frame = { url: route(change === "wrong" ? DEMO_IDS.nursery : camera), detached: false };
      const event: SenderEvent = { senderFrame: frame, sender: { isDestroyed: () => false } };
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const block = vi.spyOn(backend, "runAction").mockReturnValueOnce(gate);
      const write = vi.spyOn(backend, "formatSd");
      const pending = engine.execute("camera.restart", { camera, confirm: true });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(block).toHaveBeenCalledOnce();
      const result = ipc.handlers.get(IPC.execute)!(event, "camera.sd.format",
        { camera: "Driveway", cardRevision: 1, confirm: true }, { guard: true });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(write).not.toHaveBeenCalled();
      if (change === "route") frame.url = route(DEMO_IDS.nursery);
      if (change === "missing") event.sender = undefined;
      if (change === "closed") event.sender!.isDestroyed = () => true;
      if (change === "detached") frame.detached = true;
      if (change === "inaccessible") Object.defineProperty(frame, "url", { get() { throw new Error(SOURCE_URL); } });
      if (change === "replaced") event.senderFrame = { ...frame };
      if (change === "account") await engine.execute("auth.logout", { brand: "demo" });
      release();
      await pending;
      const reply = await result;
      expect(JSON.stringify(reply)).not.toMatch(/file:|wyze:\/\//);
      expect(reply).toMatchObject(change === "same" ? { ok: true, result: { fields: { freeMb: { value: 128000 } } } }
        : { ok: false, error: { code: change === "account" ? "not_signed_in" : "access_denied" } });
      expect(write).toHaveBeenCalledTimes(change === "same" ? 1 : 0);
    },
  );
});

describe("window.cam bridge", () => {
  it("exposes execute, commands and on over the cam: channels", async () => {
    const { cam, ipc } = await bridgeSetup();
    expect(cam.platform).toBe("linux");
    expect([...ipc.handlers.keys()].sort()).toEqual([IPC.commands, IPC.execute, IPC.saveFile, IPC.themeSearch, IPC.themeDownload].sort());
    expect([...ipc.listeners.keys()]).toEqual([IPC.titlebar]);

    const status = await cam.execute<{ account: string }[]>("auth.status");
    expect(status.ok && status.result[0]?.account).toBe("al***@example.com");

    const list = await cam.commands();
    expect(list.map((c) => c.id)).toContain("test.count");
  });

  it("carries { fresh: true } to the engine so a query skips its cache, and nothing else", async () => {
    const { cam, ipc } = await bridgeSetup();
    expect(await cam.execute("test.count")).toEqual({ ok: true, result: 1 });
    expect(await cam.execute("test.count")).toEqual({ ok: true, result: 1 });
    expect(await cam.execute("test.count", {}, { fresh: true })).toEqual({ ok: true, result: 2 });
    expect(await cam.execute("test.count")).toEqual({ ok: true, result: 2 });
    // A crafted options object reaches main only as a strict boolean.
    const handler = ipc.handlers.get(IPC.execute);
    expect(await handler?.({ senderFrame: { url: APP_URL } }, "test.count", {}, { fresh: "yes", extra: 1 })).toEqual({ ok: true, result: 2 });
  });

  it("returns engine envelopes: unknown_command, needs_confirm, then ok with confirm", async () => {
    const { cam } = await bridgeSetup();
    expect(await cam.execute("nope.nope")).toMatchObject({ ok: false, error: { code: "unknown_command" } });
    expect(await cam.execute("test.reboot")).toMatchObject({ ok: false, error: { code: "needs_confirm" } });
    expect(await cam.execute("test.reboot", { confirm: true })).toEqual({ ok: true, result: { done: true } });
    expect(await cam.execute("test.count", { extra: 1 })).toMatchObject({ ok: false, error: { code: "bad_params" } });
  });

  it("forwards host events to on() listeners until unsubscribed", async () => {
    const { cam } = await bridgeSetup();
    const seen: HostEvent[] = [];
    const off = cam.on((e) => seen.push(e));
    await cam.execute("test.events");
    expect(seen).toEqual([
      { type: "session.changed", brand: "test", state: "signed_in", storage: "keychain" },
      { type: "demo.changed", demo: true },
    ]);
    off();
    await cam.execute("test.events");
    expect(seen).toHaveLength(2);
  });

  it("delivers keys main caught to onCaughtKey listeners until unsubscribed, ignoring anything but text", async () => {
    const { cam, ipc } = await bridgeSetup();
    const got: string[] = [];
    const off = cam.onCaughtKey((combo) => got.push(combo));
    ipc.broadcast(IPC.caughtKey, "F5");
    ipc.broadcast(IPC.caughtKey, { not: "text" });
    expect(got).toEqual(["F5"]);
    off();
    ipc.broadcast(IPC.caughtKey, "F5");
    expect(got).toEqual(["F5"]);
  });

  it("refuses requests from pages that are not the app", async () => {
    const { cam, ipc, titlebar } = await bridgeSetup();
    ipc.setSender("https://evil.example/");
    expect(await cam.execute("auth.status")).toMatchObject({ ok: false, error: { code: "network_error" } });
    expect(await cam.commands()).toEqual([]);
    cam.setTitlebarColors({ color: "#000000", symbolColor: "#ffffff" });
    expect(titlebar).toEqual([]);
  });

  it("passes only well-formed titlebar colours", async () => {
    const { cam, titlebar } = await bridgeSetup();
    cam.setTitlebarColors({ color: "#111111", symbolColor: "#eeeeee" });
    cam.setTitlebarColors({ color: 5, symbolColor: "#eeeeee" } as never);
    cam.setTitlebarColors({ color: "#111111", symbolColor: "x".repeat(65) });
    expect(titlebar).toEqual([{ color: "#111111", symbolColor: "#eeeeee" }]);
  });

  it("turns a lost IPC connection into network_error instead of throwing", async () => {
    const { cam, unregister } = await bridgeSetup();
    unregister();
    expect(await cam.execute("auth.status")).toMatchObject({ ok: false, error: { code: "network_error" } });
    expect(await cam.commands()).toEqual([]);
  });
});

describe("no IPC payload carries a secret", () => {
  it("withholds results that hold a StreamSource or a token field, and names only the field", async () => {
    const { cam, withheld } = await bridgeSetup();
    for (const id of ["test.sources", "test.nested", "test.token", "test.keys"]) {
      expect(await cam.execute(id)).toMatchObject({ ok: false, error: { code: "brand_error" } });
    }
    expect(withheld).toEqual(["test.sources .result[0].url", "test.nested .result.cameras[0].stream.url", "test.token .result.session.access_token", "test.keys .result.cameras.cam1.enr"]);
    for (const s of SECRET_TEXT) expect(withheld.join("\n")).not.toContain(s);
  });

  it("never carries a token, key or source URL: results, errors, listings and events", async () => {
    const { cam, ipc } = await bridgeSetup();
    cam.on(() => {});
    await cam.commands();
    for (const id of ["auth.status", "test.leak", "test.sources", "test.nested", "test.token", "test.keys", "test.count", "test.events"]) await cam.execute(id);
    await cam.execute("test.reboot", { confirm: true });
    cam.setTitlebarColors({ color: "#000000", symbolColor: "#ffffff" });

    expect(ipc.payloads.length).toBeGreaterThan(15);
    for (const p of ipc.payloads) expect(secretField(p)).toBeNull();
    const wire = JSON.stringify(ipc.payloads);
    for (const s of SECRET_TEXT) expect(wire).not.toContain(s);
  });
});

describe("secretField", () => {
  it("finds StreamSources and secret-named fields anywhere", () => {
    expect(secretField({ camera: "c", url: "rtsp://x", path: null })).toBe(".url");
    expect(secretField([{ a: [{ camera: "c", url: "x" }] }])).toBe("[0].a[0].url");
    for (const k of ["token", "accessToken", "refresh_token", "Access-Token", "apiKey", "api_key", "keyId", "password", "enr", "p2pId", "p2p_id", "Authorization", "cookie"]) {
      expect(secretField({ deep: { [k]: "x" } })).toBe(`.deep.${k}`);
    }
  });

  it("passes the model's own shapes", () => {
    expect(secretField(null)).toBeNull();
    expect(secretField("token")).toBeNull();
    expect(secretField({ brand: "wyze", signedIn: true, keyIdLast4: "WXYZ", storage: "keychain" })).toBeNull();
    // A url without a camera is not a StreamSource (a help link, say).
    expect(secretField({ url: "https://example.com/help" })).toBeNull();
    expect(secretField({ camera: "c", online: true })).toBeNull();
    expect(secretField({ revealSecrets: false, allowImages: false })).toBeNull();
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = loop;
    expect(secretField(loop)).toBeNull();
  });
});

describe("caughtKey", () => {
  const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({ type: "keyDown", key: k, control: false, meta: false, alt: false, shift: false, ...mods });
  it("catches Ctrl+R on Windows and Linux, Cmd+R on macOS, and a bare F5 everywhere, as shortcut text", () => {
    for (const p of ["linux", "win32"]) {
      expect(caughtKey(key("r", { control: true }), p)).toBe("ctrl+KeyR");
      expect(caughtKey(key("R", { control: true }), p)).toBe("ctrl+KeyR");
      expect(caughtKey(key("r", { meta: true }), p)).toBeNull();
    }
    expect(caughtKey(key("r", { meta: true }), "darwin")).toBe("meta+KeyR");
    expect(caughtKey(key("r", { control: true }), "darwin")).toBeNull();
    for (const p of ["linux", "win32", "darwin"]) expect(caughtKey(key("F5"), p)).toBe("F5");
  });
  it("leaves force reload, other keys and key-up alone", () => {
    expect(caughtKey(key("r", { control: true, shift: true }), "linux")).toBeNull();
    expect(caughtKey(key("r", { control: true, alt: true }), "linux")).toBeNull();
    expect(caughtKey(key("F5", { control: true }), "linux")).toBeNull();
    expect(caughtKey(key("r"), "linux")).toBeNull();
    expect(caughtKey({ ...key("F5"), type: "keyUp" }, "linux")).toBeNull();
  });
});

describe("allowPermission", () => {
  it("drops a late speaker response on release and times out an unused grant", () => {
    let now = 1;
    const gate = microphoneGate(() => now);
    const late = gate.begin();
    gate.cancel();
    late();
    expect(gate.allowed()).toBe(false);
    gate.begin()();
    expect(gate.allowed()).toBe(true);
    now += 5000;
    expect(gate.allowed()).toBe(false);
  });
  const isAppUrl = (u: string) => u.startsWith("file:///app/renderer/");
  const mic = { permission: "media", requestingUrl: APP_URL, mediaTypes: ["audio"] };

  it("denies everything outside a Talk hold, the microphone included", () => {
    const ctx = { isAppUrl, talking: () => false };
    for (const permission of ["media", "geolocation", "notifications", "clipboard-read", "display-capture", "openExternal"]) {
      expect(allowPermission({ ...mic, permission }, ctx)).toBe(false);
    }
  });

  it("Talk grants only audio, only to the app, only while talking", () => {
    const ctx = { isAppUrl, talking: () => true };
    expect(allowPermission(mic, ctx)).toBe(true);
    expect(allowPermission({ ...mic, mediaTypes: ["video"] }, ctx)).toBe(false);
    expect(allowPermission({ ...mic, mediaTypes: ["audio", "video"] }, ctx)).toBe(false);
    expect(allowPermission({ ...mic, mediaTypes: [] }, ctx)).toBe(false);
    expect(allowPermission({ ...mic, requestingUrl: "https://evil.example/" }, ctx)).toBe(false);
    expect(allowPermission({ ...mic, permission: "geolocation" }, ctx)).toBe(false);
  });
});

it("withholds malformed settings and private data before a group result reaches IPC", async () => {
  const backend = createDemoBackend();
  const rules = backend.settings!.rules!;
  const ipc = fakeIpc();
  const engine = createEngine({ backends: [backend] });
  registerIpc(ipc.main, { engine, isAppUrl: url => url === APP_URL, broadcast: ipc.broadcast, setTitlebarColors: vi.fn() });
  const cam = createCamBridge(ipc.renderer, "linux");
  const read = () => cam.execute("camera.settings.get", { camera: DEMO_IDS.driveway, group: "rules" });
  expect(await read()).toMatchObject({ ok: true, result: { fields: { notify: { availability: "supported" } } } });
  for (const extra of [
    { accessHistory: ["planted-viewer"] }, { faceIdentities: ["planted-person"] },
    { property_list: [{ pid: "P1047", value: ACCESS }] }, { url: SOURCE_URL },
  ]) {
    backend.settings!.rules = async (...args) => ({ ...await rules(...args), ...extra });
    expect(await read()).toMatchObject({ ok: false, error: { code: "brand_error" } });
  }
  backend.settings!.rules = async () => { throw new Error(SOURCE_URL); };
  expect(await read()).toMatchObject({ ok: false, error: { code: "brand_error" } });
  expect(JSON.stringify(ipc.payloads)).not.toMatch(/accessHistory|faceIdentities|planted|P1047|SECRET|wyze:\/\//);
});

describe("theme bridge", () => {
  it("limits registry calls and native file saves to app pages, and keeps paths in main", async () => {
    const ipc = fakeIpc();
    const themes = {
      search: vi.fn(async () => ({ ok: true as const, extensions: [] })),
      download: vi.fn(async () => ({ ok: false as const, message: "No theme" })),
    };
    const saveFile = { choosePath: vi.fn(async (): Promise<string | null> => "/private/palette.json"), write: vi.fn(async () => {}) };
    const unregister = registerIpc(ipc.main, {
      engine: createEngine({ backends: [createDemoBackend()] }), isAppUrl: url => url === APP_URL,
      broadcast: ipc.broadcast, setTitlebarColors: vi.fn(), themes, saveFile,
    });
    const cam = createCamBridge(ipc.renderer, "linux");
    ipc.setSender("https://example.invalid/");
    expect((await cam.searchThemes("test", "rating")).ok).toBe(false);
    expect((await cam.downloadThemes("test.theme")).ok).toBe(false);
    expect((await cam.saveFile("theme.json", "{}")).status).toBe("failed");
    expect(themes.search).not.toHaveBeenCalled();
    expect(themes.download).not.toHaveBeenCalled();
    ipc.setSender(APP_URL);
    expect(await cam.searchThemes("test", "rating")).toEqual({ ok: true, extensions: [] });
    expect(themes.search).toHaveBeenCalledWith("test", "rating");
    expect(await cam.downloadThemes("test.theme")).toEqual({ ok: false, message: "No theme" });
    expect(themes.download).toHaveBeenCalledWith("test.theme");
    for (const name of ["../theme.json", "theme.sh", "theme.json.exe"]) {
      expect((await cam.saveFile(name, "{}")).status).toBe("failed");
    }
    expect(saveFile.choosePath).not.toHaveBeenCalled();
    expect(await cam.saveFile("theme.json", "{}")).toEqual({ status: "saved", name: "palette.json" });
    expect(saveFile.write).toHaveBeenCalledWith("/private/palette.json", "{}");
    saveFile.choosePath.mockResolvedValueOnce(null);
    expect(await cam.saveFile("theme.json", "{}")).toEqual({ status: "canceled" });
    expect(saveFile.write).toHaveBeenCalledTimes(1);
    unregister();
    expect(ipc.handlers.size).toBe(0);
  });
});
