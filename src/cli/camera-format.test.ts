import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, it, vi } from "vitest";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import { nodeHost, runCli } from "./index";
import { createMcpServer, type McpOptions } from "./mcp";

const camera = DEMO_IDS.driveway;
const name = "camera_sd_format";
const args = { camera, cardRevision: 1 };

it("requires CLI --confirm at the default Full grant and prints verified table and JSON results", async () => {
  for (const format of ["table", "json"]) {
    const backend = createDemoBackend();
    const host = { ...nodeHost({ demoBackend: () => backend }), env: {}, isTTY: false };
    const run = async (...flags: string[]) => {
      let output = "";
      const print = (s: string) => { output += s; };
      const code = await runCli(["run", "--demo", "camera.sd.format", "--params", JSON.stringify(args), "--format", format, ...flags],
        { stdout: print, stderr: print }, host);
      return { code, output };
    };
    expect((await run()).code).not.toBe(0);
    expect(backend.extras(camera).sd?.freeMb).toBe(41300);
    const { code, output } = await run("--confirm");
    expect(code).toBe(0);
    if (format === "json") expect(JSON.parse(output)).toMatchObject({ ok: true, result: { fields: { freeMb: { value: 128000 } } } });
    else expect(output).toMatch(/FREE MB\s+availability\s+read_only\s+value\s+128000/);
  }
});

async function connect(options: McpOptions = {}) {
  const settings = memorySettings();
  const backend = createDemoBackend();
  const write = vi.spyOn(backend, "formatSd");
  const engine = createEngine({ backends: [backend], settings, surface: "mcp" });
  const server = createMcpServer(engine, { watchMs: 0, ...options });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = (confirm?: boolean) => client.callTool({ name, arguments: { ...args, confirm } });
  const close = async () => { await client.close(); await server.close(); };
  return { backend, engine, client, call, close, settings, write };
}

it("hides format on bare demo MCP until Full, tracks revocation and rejects hidden direct calls", async () => {
  const { client, call, close, settings, write } = await connect();
  try {
    const list = async () => (await client.listTools()).tools;
    const initial = (await list()).map(t => t.name);
    expect(initial).toContain("camera_snapshot");
    expect(initial).not.toContain(name);
    expect(JSON.stringify(await call(true))).toContain("access_denied");
    await settings.update({ mcpAccess: "full" });
    const tool = (await list()).find(t => t.name === name)!;
    expect(tool.annotations).toMatchObject({ destructiveHint: true, idempotentHint: false });
    expect(tool.inputSchema.required).toEqual(["camera", "cardRevision", "confirm"]);
    expect(JSON.stringify(await call())).toContain("needs_confirm");
    const changed = vi.fn();
    client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
    await settings.update({ mcpAccess: "changes" });
    expect(JSON.stringify(await call(true))).toContain("access_denied");
    expect(changed).toHaveBeenCalledTimes(1);
    expect((await list()).map(t => t.name)).toEqual(initial);
    expect(write).not.toHaveBeenCalled();
    await settings.update({ mcpAccess: "full" });
    expect((await call(true)).structuredContent).toMatchObject({ camera, fields: { freeMb: { value: 128000 } } });
    expect(write).toHaveBeenCalledTimes(1);
  } finally { await close(); }
});

it("does not broaden a narrower server grant or bypass MCP flags", async () => {
  for (const options of [{ readOnly: true }, { allow: ["camera.sd.get"] },
    { grant: async () => ({ level: "changes" as const, images: true, secrets: true }) }]) {
    const { client, call, close, settings, write } = await connect(options);
    try {
      await settings.update({ mcpAccess: "full" });
      expect((await client.listTools()).tools.some(t => t.name === name)).toBe(false);
      expect((await call(true)).isError).toBe(true);
      expect(write).not.toHaveBeenCalled();
    } finally { await close(); }
  }
});

it("rejects a downgrade while waiting behind another command on the same camera", async () => {
  const { engine, backend, settings, call, write, close } = await connect();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const action = vi.spyOn(backend, "runAction").mockReturnValueOnce(gate);
  try {
    await settings.update({ mcpAccess: "full" });
    const pending = engine.execute("camera.restart", { camera, confirm: true });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(action).toHaveBeenCalledOnce();
    const get = vi.spyOn(settings, "get");
    const result = call(true);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(get.mock.calls.length).toBeGreaterThanOrEqual(2); // Access and camera resolution passed.
    expect(write).not.toHaveBeenCalled();
    await settings.update({ mcpAccess: "changes" });
    release();
    expect(await pending).toMatchObject({ ok: true });
    expect(JSON.stringify(await result)).toContain("access_denied");
    expect(write).not.toHaveBeenCalled();
  } finally { release(); await close(); }
});
