import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { accessControl } from "../core/access";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import { nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

const camera = DEMO_IDS.driveway;

it("shows bounds in CLI tables and requires --confirm for audible activation", async () => {
  const host = { ...nodeHost(), env: {}, isTTY: false };
  async function run(id: string, params: object, ...flags: string[]) {
    let output = "";
    const print = (s: string) => { output += s; };
    const code = await runCli(["run", "--demo", id, "--params", JSON.stringify({ camera, ...params }), ...flags],
      { stdout: print, stderr: print }, host);
    return { code, output };
  }
  expect((await run("camera.settings.get", { group: "detection" }, "--format", "table")).output)
    .toMatch(/SOUND SENSITIVITY\s+min\s+5\s+max\s+95\s+step\s+5/);
  const id = "camera.motion_warning.enable";
  expect((await run(id, { expected: false }, "--format", "json")).output).toContain("needs_confirm");
  const confirmed = await run(id, { expected: false }, "--confirm", "--format", "json");
  expect(confirmed.code).toBe(0);
  expect(JSON.parse(confirmed.output)).toMatchObject({ ok: true, result: { setting: "motionWarning", value: true } });
});

it("exposes the typed MCP tools under Changes and honors a revoked grant", async () => {
  const settings = memorySettings({ mcpAccess: "changes" });
  const access = accessControl(settings, "mcp");
  const engine = createEngine({ backends: [createDemoBackend()], settings, surface: "mcp", authorize: access.authorize });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const { tools } = await client.listTools();
    const name = "camera_motion_warning_enable";
    expect(tools.find(t => t.name === name)?.inputSchema.required).toContain("confirm");
    expect(tools.find(t => t.name === "camera_warning_sound_set")?.inputSchema.properties).toMatchObject({
      sound: { enum: ["voice", "tone"] },
    });
    const call = (confirm: boolean) => client.callTool({ name, arguments: { camera, expected: false, confirm } });
    expect(JSON.stringify((await call(false)).content)).toContain("needs_confirm");
    expect((await call(true)).structuredContent).toMatchObject({ value: true });
    await settings.update({ mcpAccess: "read" });
    expect((await client.listTools()).tools.some(t => t.name === name)).toBe(false);
    expect((await call(true)).isError).toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
});
