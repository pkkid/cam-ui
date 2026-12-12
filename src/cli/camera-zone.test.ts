import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { accessControl } from "../core/access";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import type { SettingsSnapshot } from "../core/model";
import { zoneValue } from "../core/settings-groups/camera-zone";
import { runCli, nodeHost } from "./index";
import { createMcpServer } from "./mcp";

const camera = DEMO_IDS.driveway;
const params = { camera, group: "zone" };

it("prints a zone summary in tables and machine-editable fields in JSON, requiring --confirm to narrow", async () => {
  const backend = createDemoBackend();
  const host = { ...nodeHost({ demoBackend: () => backend }), env: {}, isTTY: false };
  async function run(id: string, input: unknown, format: string, confirm = false) {
    const args = ["run", "--demo", id, "--params", JSON.stringify(input), "--format", format];
    if (confirm) args.push("--confirm");
    let output = "";
    const write = (s: string) => { output += s; };
    await runCli(args, { stdout: write, stderr: write }, host);
    return output;
  }
  const get = "camera.settings.get";
  const set = "camera.detection_zone.set";
  const expected = zoneValue(JSON.parse(await run(get, params, "json")).result)!;
  const table = await run(get, params, "table");
  expect(table).toMatch(/selected\s+\d+ \/ 144/);
  expect(table).not.toContain(expected.mask);
  const change = { camera, enabled: true, expected, mask: "1" + "0".repeat(143) };
  expect(await run(set, change, "table")).toContain("needs_confirm");
  expect(await run(set, change, "table", true)).toMatch(/selected\s+1 \/ 144/);
});

it("offers the typed MCP setter with Changes and enforces revocation and confirmation", async () => {
  const settings = memorySettings({ mcpAccess: "changes" });
  const access = accessControl(settings, "mcp");
  const engine = createEngine({ backends: [createDemoBackend()], surface: "mcp", settings, authorize: access.authorize });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "zone-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const name = "camera_detection_zone_set";
    const { tools } = await client.listTools();
    expect(tools.find(t => t.name === name)?.inputSchema.properties).toMatchObject({
      expected: { type: "object" }, mask: { type: "string" }, confirm: { type: "boolean" },
    });
    const result = await client.callTool({ name: "camera_settings_get", arguments: params });
    const expected = zoneValue(result.structuredContent as SettingsSnapshot<"zone">)!;
    const change = { camera, enabled: true, expected, mask: "1" + "0".repeat(143) };
    expect((await client.callTool({ name, arguments: change })).isError).toBe(true);
    const args = { ...change, confirm: true };
    expect((await client.callTool({ name, arguments: args })).structuredContent).toMatchObject({ fields: { mask: { value: change.mask } } });
    await settings.update({ mcpAccess: "read" });
    expect((await client.callTool({ name, arguments: args })).isError).toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
});
