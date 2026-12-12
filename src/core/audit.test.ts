import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AUDIT_MAX_LINES, type AuditEntry, auditHook, fileAudit, memoryAudit, readAudit, redactParams, weekDays } from "./audit";
import { createDemoBackend, createDemoStreams } from "./demo";
import { createEngine } from "./engine";
import { type AnyCommand, defineCommand, type Surface } from "./spec";

const SECRET = "hunter2-very-secret";
const PICTURE = "AAAA-fixture-picture-bytes";

/** Test commands: a query, a secret-taking disruptive write, and a picture. */
const specs: AnyCommand[] = [
  defineCommand({ id: "thing.list", label: "List things", params: z.object({}), effect: "query", scope: "account", run: async () => ["a"] }),
  defineCommand({
    id: "thing.key.set",
    label: "Set key",
    params: z.object({ apiKey: z.string(), password: z.string().nullable().optional() }),
    effect: "disruptive",
    scope: "account",
    run: async () => ({ ok: true }),
  }),
  defineCommand({
    id: "thing.snapshot",
    label: "Snapshot",
    params: z.object({}),
    effect: "query",
    scope: "account",
    sensitive: "image",
    run: async () => ({ data: PICTURE, mimeType: "image/jpeg", token: SECRET }),
  }),
];

const engineWith = (surface: Surface, log = memoryAudit()) => ({
  log,
  engine: createEngine({
    backends: [createDemoBackend()],
    streams: createDemoStreams(),
    commands: specs,
    surface,
    onExecuted: auditHook(log),
    clock: () => Date.parse("2026-11-13T10:00:00Z"),
  }),
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cam-ui-audit-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const readLines = async (path: string): Promise<AuditEntry[]> =>
  (await readFile(path, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as AuditEntry);

describe("redactParams", () => {
  it("removes passwords, codes, tokens, API keys and camera keys at any depth, and keeps the rest", () => {
    const out = redactParams({
      password: SECRET,
      code: "123456",
      accessToken: SECRET,
      apiKey: SECRET,
      keyId: SECRET,
      enr: SECRET,
      p2pId: SECRET,
      camera: "Front door",
      confirm: true,
      nested: { refresh_token: SECRET, list: [{ passphrase: SECRET }, "plain"] },
      cleared: null,
    });
    expect(out).toEqual({
      password: "[removed]",
      code: "[removed]",
      accessToken: "[removed]",
      apiKey: "[removed]",
      keyId: "[removed]",
      enr: "[removed]",
      p2pId: "[removed]",
      camera: "Front door",
      confirm: true,
      nested: { refresh_token: "[removed]", list: [{ passphrase: "[removed]" }, "plain"] },
      cleared: null,
    });
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  // Planted values shaped like M6's secrets, in fields whose names give nothing away.
  const PLANTED = {
    wyzeSource: `wyze://192.0.2.13?uid=FAKEP2P${SECRET}&enr=${SECRET}&mac=02AA00000003&model=HL_CAM4&dtls=true`,
    kvsSource: `kvs:wss://kinesis.example.invalid/?X-Amz-Signature=${SECRET}`,
    kvsBare: `kvs:${SECRET}`,
    rtsp: `rtsp://admin:${SECRET}@192.0.2.20/live`,
    signaling: `wss://m-0000.kinesisvideo.example.invalid/?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA0000/x&X-Amz-Signature=${SECRET}`,
    amzQueryInHttps: `https://bucket.example.invalid/clip.mp4?X-Amz-Security-Token=${SECRET}`,
    tokenQuery: `https://example.invalid/media?access_token=${SECRET}`,
    turn: `turn:192.0.2.30:3478?transport=udp`,
    turns: `turns:turn.example.invalid:443 ${SECRET}`,
    // AWS key ids (AKIA/ASIA + 16), built at runtime so the source holds no key-shaped literal for secret scanners.
    accessKeyId: "AK" + "IA" + "ABCDEFGHIJKLMNOP",
    sessionKeyId: "AS" + "IA" + "ABCDEFGHIJKLMNOP",
    jwt: `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.${SECRET}`,
    bearer: `Bearer ${SECRET}xyz`,
    embedded: `see wyze://192.0.2.1?enr=${SECRET} for details`,
  };

  it("removes secret-shaped values in any field, at any depth and in lists", () => {
    const out = redactParams({
      ...PLANTED,
      nested: { deeper: { note: PLANTED.signaling, iceServers: [{ urls: [PLANTED.turn], username: "1700000000:cam", credential: SECRET }] } },
      list: [PLANTED.kvsSource, "plain"],
    }) as Record<string, unknown>;
    for (const k of Object.keys(PLANTED)) expect(out[k], k).toBe("[removed]");
    expect(out.nested).toEqual({ deeper: { note: "[removed]", iceServers: [{ urls: ["[removed]"], username: "[removed]", credential: "[removed]" }] } });
    expect(JSON.stringify(out)).not.toContain("1700000000:cam");
    expect(out.list).toEqual(["[removed]", "plain"]);
    const text = JSON.stringify(out);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("AKIA");
    expect(text).not.toContain("ASIA");
  });

  it("keeps ordinary values: names, ids, times, plain URLs and text that only mentions a scheme", () => {
    const plain = {
      camera: "Front door",
      name: "Turn: left at the gate",
      id: "cam_3f9a2b",
      at: "2026-12-09T10:00:00.000Z",
      snapshotDir: "/home/someone/Pictures/Cam UI",
      docs: "https://github.com/pkkid/cam-ui?tab=readme",
      quality: "hd",
      user: { username: "someone", urls: ["stun:192.0.2.40:3478"] },
      level: 3,
      on: true,
    };
    expect(redactParams(plain)).toEqual(plain);
  });

  it("redacts a planted value in the audit file written through the engine", async () => {
    const { engine, log } = engineWith("cli");
    await engine.execute("thing.key.set", { apiKey: "k", password: PLANTED.signaling });
    await engine.execute("thing.list", { note: PLANTED.wyzeSource, deep: { more: [PLANTED.jwt] } });
    const text = JSON.stringify(log.entries);
    expect(text).not.toContain(SECRET);
    expect(log.entries[1]?.params).toEqual({ note: "[removed]", deep: { more: ["[removed]"] } });
  });
});

describe("engine audit", () => {
  it("logs one line per CLI command with time, surface, id, effect, outcome and redacted params", async () => {
    const { engine, log } = engineWith("cli");
    await engine.execute("thing.list");
    await engine.execute("thing.key.set", { apiKey: SECRET });
    await engine.execute("thing.key.set", { apiKey: SECRET, confirm: true });
    await engine.execute("thing.key.set", { apiKey: 42 });
    await engine.execute("no.such.command", { password: SECRET });
    const time = "2026-11-13T10:00:00.000Z";
    expect(log.entries).toEqual([
      { time, surface: "cli", id: "thing.list", effect: "query", ok: true, params: {} },
      { time, surface: "cli", id: "thing.key.set", effect: "disruptive", ok: false, code: "needs_confirm", params: { apiKey: "[removed]" } },
      { time, surface: "cli", id: "thing.key.set", effect: "disruptive", ok: true, params: { apiKey: "[removed]", confirm: true } },
      { time, surface: "cli", id: "thing.key.set", effect: "disruptive", ok: false, code: "bad_params", params: { apiKey: "[removed]" } },
      { time, surface: "cli", id: "no.such.command", effect: null, ok: false, code: "unknown_command", params: { password: "[removed]" } },
    ]);
  });

  it("never logs a result: a picture or a secret in it stays out", async () => {
    const { engine, log } = engineWith("mcp");
    const res = await engine.execute("thing.snapshot");
    expect(res.ok).toBe(true);
    const text = JSON.stringify(log.entries);
    expect(text).not.toContain(PICTURE);
    expect(text).not.toContain(SECRET);
    expect(log.entries).toEqual([{ time: "2026-11-13T10:00:00.000Z", surface: "mcp", id: "thing.snapshot", effect: "query", ok: true, params: {} }]);
  });

  it("does not log the window", async () => {
    const { engine, log } = engineWith("ui");
    await engine.execute("thing.list");
    expect(log.entries).toEqual([]);
  });

  it("writes audit.jsonl with mode 600, and a failing log never fails the command", async () => {
    const path = join(dir, "audit.jsonl");
    const { engine } = engineWith("cli", Object.assign(fileAudit(path), { entries: [] }));
    await engine.execute("thing.key.set", { apiKey: SECRET, confirm: true });
    expect((await readLines(path)).map((l) => [l.surface, l.id, l.ok])).toEqual([["cli", "thing.key.set", true]]);
    expect(await readFile(path, "utf8")).not.toContain(SECRET);
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);

    const broken = { entries: [], append: async () => Promise.reject(new Error("disk full")) };
    expect(await engineWith("mcp", broken).engine.execute("thing.list")).toMatchObject({ ok: true });
  });
});

describe("fileAudit", () => {
  it("keeps the newest lines under the cap", async () => {
    const path = join(dir, "nested", "audit.jsonl");
    const log = fileAudit(path, 10);
    for (let i = 0; i < 40; i++) {
      await log.append({ time: new Date(i).toISOString(), surface: "cli", id: `n.${i}`, effect: "query", ok: true, params: {} });
    }
    expect((await readLines(path)).map((l) => l.id)).toEqual(Array.from({ length: 10 }, (_, i) => `n.${30 + i}`));
    // A new log over an existing file counts what is there.
    const again = fileAudit(path, 10);
    for (let i = 40; i < 45; i++) await again.append({ time: new Date(i).toISOString(), surface: "mcp", id: `n.${i}`, effect: "query", ok: true, params: {} });
    expect((await readLines(path)).map((l) => l.id)).toEqual(Array.from({ length: 10 }, (_, i) => `n.${35 + i}`));
  });
});

describe("readAudit", () => {
  /** Local noon on Sat Nov 14 2026, so day boundaries are the viewer's own. */
  const now = new Date(2026, 10, 14, 12).getTime();
  const at = (daysAgo: number, hour = 9) => new Date(2026, 10, 14 - daysAgo, hour).toISOString();
  const line = (o: Partial<AuditEntry> & { time: string }) => JSON.stringify({ surface: "cli", id: "camera.list", effect: "query", ok: true, params: {}, ...o });
  const write = async (lines: string[]) => {
    const file = join(dir, "audit.jsonl");
    await writeFile(file, `${lines.join("\n")}\n`);
    return file;
  };

  it("summarises the week by local day, newest first, with the needs-confirm count and the last MCP use", async () => {
    const file = await write([
      line({ time: at(9), surface: "mcp", id: "camera.get" }), // before the week: only mcpLastAt
      line({ time: at(6, 8), id: "camera.restart", effect: "disruptive", ok: false, code: "needs_confirm" }),
      line({ time: at(2), surface: "mcp", id: "camera.rename", effect: "write", params: { password: "[removed]" } }),
      line({ time: at(0, 7), id: "camera.restart", effect: "disruptive", ok: false, code: "needs_confirm" }),
      line({ time: at(0, 10), id: "stream.status" }),
    ]);
    const r = await readAudit(file, { now, limit: 20 });
    expect(r.week).toEqual(weekDays(now).map((date, i) => ({ date, count: [1, 0, 0, 0, 1, 0, 2][i] })));
    expect(r.week[6]?.date).toBe("2026-11-14");
    expect(r.weekTotal).toBe(4);
    expect(r.needsConfirm).toBe(2);
    expect(r.mcpLastAt).toBe(at(2));
    expect(r.entries.map((e) => e.id)).toEqual(["stream.status", "camera.restart", "camera.rename", "camera.restart"]);
    expect(r.entries[1]).toEqual({ at: at(0, 7), surface: "cli", id: "camera.restart", effect: "disruptive", ok: false, code: "needs_confirm" });
    // Params are never part of the summary.
    expect(JSON.stringify(r)).not.toContain("password");
  });

  it("limits the entries but still counts the whole week", async () => {
    const file = await write(Array.from({ length: 30 }, (_, i) => line({ time: new Date(2026, 10, 14, 0, i).toISOString() })));
    const r = await readAudit(file, { now, limit: 5 });
    expect(r.entries).toHaveLength(5);
    expect(r.weekTotal).toBe(30);
  });

  it("skips malformed lines", async () => {
    const file = await write([
      "not json",
      "[1,2]",
      "null",
      JSON.stringify({ time: "yesterday", surface: "cli", id: "a", ok: true }),
      JSON.stringify({ time: at(1), surface: "ui", id: "a", ok: true }),
      JSON.stringify({ time: at(1), surface: "cli", id: "", ok: true }),
      JSON.stringify({ time: at(1), surface: "cli", id: "a" }),
      JSON.stringify({ time: at(1), surface: "mcp", id: "camera.list", ok: true, effect: "nonsense" }),
      `{"time":"${at(1)}","surface":"cli","id":"trunc`,
    ]);
    const r = await readAudit(file, { now, limit: 20 });
    expect(r.weekTotal).toBe(1);
    expect(r.entries).toEqual([{ at: at(1), surface: "mcp", id: "camera.list", effect: null, ok: true, code: null }]);
    expect(r.mcpLastAt).toBe(at(1));
  });

  it(`reads only the newest ${AUDIT_MAX_LINES} lines`, async () => {
    const lines = [line({ time: at(1), surface: "mcp", id: "too.old" }), ...Array.from({ length: AUDIT_MAX_LINES }, () => line({ time: at(0) }))];
    const r = await readAudit(await write(lines), { now, limit: 200 });
    expect(r.weekTotal).toBe(AUDIT_MAX_LINES);
    expect(r.mcpLastAt).toBeNull();
    expect(r.entries.some((e) => e.id === "too.old")).toBe(false);
  });

  it("answers an empty week for a missing file or no config dir", async () => {
    for (const path of [join(dir, "missing.jsonl"), null]) {
      const r = await readAudit(path, { now, limit: 20 });
      expect(r).toEqual({ entries: [], week: weekDays(now).map((date) => ({ date, count: 0 })), weekTotal: 0, needsConfirm: 0, mcpLastAt: null });
    }
  });

  it("reads what fileAudit wrote", async () => {
    const file = join(dir, "audit.jsonl");
    await fileAudit(file).append({ time: new Date(now - 60_000).toISOString(), surface: "mcp", id: "camera.list", effect: "query", ok: true, params: {} });
    expect(await readAudit(file, { now, limit: 20 })).toMatchObject({ weekTotal: 1, mcpLastAt: new Date(now - 60_000).toISOString(), entries: [{ id: "camera.list", surface: "mcp" }] });
  });
});

it.each(["cli", "mcp"] as const)("redacts both masks from rejected %s inputs before serialization", async surface => {
  const path = join(dir, "audit.jsonl");
  const engine = createEngine({ backends: [createDemoBackend()], surface, onExecuted: auditHook(fileAudit(path)) });
  const params = { camera: "demo", enabled: true, mask: "101010111101", expected: { mask: "001110101110", enabled: false } };
  expect(await engine.execute("camera.detection_zone.set", params)).toMatchObject({ ok: false, error: { code: "bad_params" } });
  const text = await readFile(path, "utf8");
  expect(text).not.toContain(params.mask);
  expect(text).not.toContain(params.expected.mask);
  expect(JSON.parse(text).params).toEqual({ ...params, mask: "[removed]", expected: { enabled: false, mask: "[removed]" } });
  expect(redactParams({ MASK: "hidden", unmasked: true })).toEqual({ MASK: "[removed]", unmasked: true });
});

it.each(["cli", "mcp"] as const)("omits private device data from rejected %s settings requests", async surface => {
  const log = memoryAudit();
  const engine = createEngine({ backends: [createDemoBackend()], surface, onExecuted: auditHook(log) });
  const raw = {
    property_list: [{ pid: "P1047", value: "planted-property" }],
    faceIdentities: ["planted-person"], access_history: [{ viewer: "planted-viewer" }],
    token: "planted-key", stream: "rtsp://planted.invalid/live",
  };
  const reply = await engine.execute("camera.settings.get", { camera: "Driveway", group: "rules", raw });
  expect(reply).toMatchObject({ ok: false, error: { code: "bad_params" } });
  expect(log.entries).toMatchObject([{ surface, code: "bad_params", params: { group: "rules" } }]);
  expect(JSON.stringify([reply, log.entries])).not.toMatch(/planted|P1047|rtsp:/);
});
