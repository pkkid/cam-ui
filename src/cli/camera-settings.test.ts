import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { accessControl } from "../core/access";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import type { SettingsSnapshot } from "../core/model";
import { nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

const params = { camera: DEMO_IDS.driveway, group: "alerts", fresh: true };
const snapshot: SettingsSnapshot<"alerts"> = {
  camera: params.camera, group: "alerts", readAt: "2026-12-01T00:00:00Z", stale: false,
  fields: { notifications: { availability: "supported", value: false } },
};

function fixture() {
  const backend = createDemoBackend();
  backend.settings = { alerts: async () => snapshot };
  return backend;
}

it("prints the actual switch in CLI table output and the whole snapshot in JSON", async () => {
  for (const format of ["table", "json"]) {
    let output = "";
    const host = { ...nodeHost({ demoBackend: fixture }), env: {}, isTTY: false };
    const code = await runCli(["run", "--demo", "camera.settings.get", "--params", JSON.stringify(params), "--format", format],
      { stdout: (s) => { output += s; }, stderr: (s) => { throw new Error(s); } }, host);
    expect(code).toBe(0);
    if (format === "table") expect(output).toMatch(/NOTIFICATIONS\s+availability\s+supported\s+value\s+false/);
    else expect(JSON.parse(output)).toEqual({ ok: true, result: snapshot });
  }
});

it("exposes the typed read through MCP and obeys the current grant", async () => {
  const settings = memorySettings({ mcpAccess: "read" });
  const access = accessControl(settings, "mcp");
  const engine = createEngine({ backends: [fixture()], surface: "mcp", settings, authorize: access.authorize });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const { tools } = await client.listTools();
    const name = "camera_settings_get";
    expect(tools.find((t) => t.name === name)?.inputSchema.properties).toMatchObject({
      group: { enum: expect.arrayContaining(["alerts"]) }, fresh: { type: "boolean" },
    });
    expect(tools.some((t) => t.name === "camera_notifications_set")).toBe(false);
    expect((await client.callTool({ name, arguments: params })).structuredContent).toEqual(snapshot);
    await settings.update({ mcpAccess: "off" });
    expect((await client.callTool({ name, arguments: params })).isError).toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
});

it("reports a restart request in CLI table, JSON and MCP text and structured results", async () => {
  const camera = "Driveway";
  const message = "Requested restart of Driveway.";
  for (const format of ["table", "json"]) {
    let output = "";
    const host = { ...nodeHost(), env: {}, isTTY: false };
    const code = await runCli(["run", "--demo", "camera.restart", "--params", JSON.stringify({ camera }), "--confirm", "--format", format],
      { stdout: s => { output += s; }, stderr: s => { throw new Error(s); } }, host);
    expect(code).toBe(0);
    if (format === "table") expect(output.trim()).toBe(message);
    else expect(JSON.parse(output)).toMatchObject({ ok: true, result: { message, setting: "restart", value: null } });
  }

  const engine = createEngine({ backends: [createDemoBackend()], surface: "mcp", settings: memorySettings({ mcpAccess: "changes" }) });
  const server = createMcpServer(engine, { watchMs: 0 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const reply = await client.callTool({ name: "camera_restart", arguments: { camera, confirm: true } });
    expect(reply.structuredContent).toMatchObject({ message, setting: "restart", value: null });
    expect(reply.content).toMatchObject([{ type: "text", text: expect.stringContaining(message) }]);
  } finally {
    await client.close();
    await server.close();
  }
});
