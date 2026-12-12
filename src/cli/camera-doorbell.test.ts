import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { accessControl } from "../core/access";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import { nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

const camera = DEMO_IDS.frontDoor;
const ring = { camera, expected: true, enabled: false };
const chime = { camera, expected: "mechanical", type: "off" };

it("lists only installed choices in the CLI and requires explicit confirmation in JSON", async () => {
  const host = { ...nodeHost(), env: {}, isTTY: false };
  async function run(id: string, params: object, ...args: string[]) {
    let output = "";
    const print = (s: string) => { output += s; };
    const code = await runCli(["run", "--demo", id, "--params", JSON.stringify(params), ...args], { stdout: print, stderr: print }, host);
    return { code, output };
  }
  const { output } = await run("camera.settings.get", { camera, group: "doorbell" }, "--format", "table");
  expect(output).toMatch(/CHIME\s+choices\s+mechanical, off/);
  expect(output).not.toContain("digital");
  for (const [id, params] of [["camera.chime.set", chime], ["camera.ring_notifications.set", ring]] as const) {
    expect((await run(id, params, "--format", "json")).output).toContain("needs_confirm");
    const confirmed = await run(id, params, "--format", "json", "--confirm");
    expect(confirmed.code).toBe(0);
    expect(JSON.parse(confirmed.output)).toMatchObject({ ok: true, result: { camera, group: "doorbell", stale: false } });
  }
});

it("applies MCP grants, schema, confirmation and independent verified writes", async () => {
  const settings = memorySettings({ mcpAccess: "changes", allowImages: false });
  const access = accessControl(settings, "mcp");
  const engine = createEngine({ backends: [createDemoBackend()], surface: "mcp", settings, authorize: access.authorize });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const { tools } = await client.listTools();
    const chimeId = "camera_chime_set";
    const ringId = "camera_ring_notifications_set";
    expect(tools.find(t => t.name === chimeId)?.inputSchema.properties).toMatchObject({
      type: { enum: ["mechanical", "digital", "off"] }, confirm: { type: "boolean" },
    });
    expect(tools.find(t => t.name === ringId)?.inputSchema.properties).toMatchObject({
      enabled: { type: "boolean" }, confirm: { type: "boolean" }, expected: { type: "boolean" },
    });
    expect((await client.callTool({ name: chimeId, arguments: { ...chime, type: "digital" } })).isError).toBe(true);
    for (const [name, params] of [[chimeId, chime], [ringId, ring]] as const) {
      expect((await client.callTool({ name, arguments: params })).isError).toBe(true);
      expect((await client.callTool({ name, arguments: { ...params, confirm: true } })).structuredContent)
        .toMatchObject({ camera, group: "doorbell" });
    }
    await settings.update({ mcpAccess: "read" });
    expect((await client.callTool({ name: ringId, arguments: { camera, enabled: true, expected: false } })).isError).toBe(true);
    expect((await client.callTool({ name: "camera_settings_get", arguments: { camera, group: "doorbell" } })).structuredContent)
      .toMatchObject({ fields: { ringNotifications: { value: false }, chime: { value: "off" } } });
  } finally {
    await client.close();
    await server.close();
  }
});
