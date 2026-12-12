import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { accessControl } from "../core/access";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import { nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

it.each(["smoke", "co"])("shares confirmed %s recognition across CLI and MCP and enforces revocation", async kind => {
  const backend = createDemoBackend();
  const settings = memorySettings({ mcpAccess: "changes" });
  const access = accessControl(settings, "mcp");
  const engine = createEngine({ backends: [backend], surface: "mcp", settings, authorize: access.authorize });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "alarm-test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const camera = DEMO_IDS.driveway;
    const id = `camera.${kind}_alarm.set`;
    const name = id.replaceAll(".", "_");
    const off = { camera, expected: true, enabled: false };
    const host = { ...nodeHost({ demoBackend: () => backend }), env: {}, isTTY: false };
    async function cli(format: string, ...extra: string[]) {
      let output = "";
      const write = (s: string) => { output += s; };
      await runCli(["run", "--demo", id, "--params", JSON.stringify(off), "--format", format, ...extra],
        { stdout: write, stderr: write }, host);
      return output;
    }
    const tools = (await client.listTools()).tools;
    const schema = tools.find(t => t.name === name)?.inputSchema;
    expect(schema?.properties).toMatchObject({ expected: { type: "boolean" }, enabled: { type: "boolean" }, confirm: { type: "boolean" } });
    expect(schema?.required).toEqual(expect.arrayContaining(["expected", "camera", "enabled"]));
    expect((await client.callTool({ name, arguments: off })).isError).toBe(true);
    expect(await cli("table")).toContain("needs_confirm");
    expect(JSON.parse(await cli("json", "--confirm")).result).toMatchObject({ setting: `${kind}Alarm`, value: false });
    const on = { camera, expected: false, enabled: true };
    expect((await client.callTool({ name, arguments: on })).structuredContent).toMatchObject({ value: true });
    await settings.update({ mcpAccess: "read" });
    expect((await client.callTool({ name, arguments: { ...off, confirm: true } })).isError).toBe(true);
    expect(await cli("table", "--confirm")).toContain("no longer listens");
  } finally {
    await client.close();
    await server.close();
  }
});
