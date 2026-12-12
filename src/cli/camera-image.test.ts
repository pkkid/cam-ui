import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { accessControl } from "../core/access";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import { nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

const camera = DEMO_IDS.driveway;

it("prints the reported choices in a table and a confirmed recording change in JSON", async () => {
  const host = { ...nodeHost(), env: {}, isTTY: false };
  let output = "";
  const io = { stdout: (text: string) => { output += text; }, stderr: (text: string) => { throw new Error(text); } };
  const args = ["run", "--demo"];
  expect(await runCli([...args, "camera.settings.get", "--params", JSON.stringify({ camera, group: "image" }), "--format", "table"], io, host)).toBe(0);
  expect(output).toMatch(/INFRARED\s+choices\s+far, near, off/);
  expect(output).toMatch(/RECORD SOUND\s+availability\s+supported\s+value\s+true/);
  output = "";
  expect(await runCli([...args, "camera.record_sound.set", "--params", JSON.stringify({ camera, enabled: false }), "--confirm", "--format", "json"], io, host)).toBe(0);
  expect(JSON.parse(output)).toMatchObject({ ok: true, result: { setting: "recordSound", value: false } });
});

it("enforces MCP grants, typed choices, confirmation and fresh readback without image access", async () => {
  const settings = memorySettings({ mcpAccess: "changes", allowImages: false });
  const access = accessControl(settings, "mcp");
  const engine = createEngine({ backends: [createDemoBackend()], surface: "mcp", settings, authorize: access.authorize });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const { tools } = await client.listTools();
    const name = "camera_record_sound_set";
    expect(tools.find(t => t.name === name)?.inputSchema.properties).toMatchObject({
      enabled: { type: "boolean" }, confirm: { type: "boolean" }, expected: { type: "boolean" },
    });
    expect(tools.find(t => t.name === "camera_infrared_set")?.inputSchema.properties).toMatchObject({ mode: { enum: ["far", "near", "off"] } });
    const params = { camera, enabled: false };
    expect((await client.callTool({ name, arguments: params })).isError).toBe(true);
    expect((await client.callTool({ name, arguments: { ...params, confirm: true } })).structuredContent).toMatchObject({ value: false });
    await settings.update({ mcpAccess: "read" });
    expect((await client.callTool({ name, arguments: { camera, enabled: true } })).isError).toBe(true);
    expect((await client.callTool({ name: "camera_settings_get", arguments: { camera, group: "image" } })).structuredContent)
      .toMatchObject({ fields: { recordSound: { value: false } } });
  } finally {
    await client.close();
    await server.close();
  }
});
