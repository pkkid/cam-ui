import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { accessControl } from "../core/access";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import { nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

const camera = DEMO_IDS.driveway;
const params = { camera, enabled: true, mode: "events_only", expected: { enabled: true, mode: "continuous", cardRevision: 1 } };

it("shows capacity and recording in CLI table and JSON, including confirmed edits", async () => {
  for (const format of ["table", "json"]) {
    for (const write of [false, true]) {
      let output = "";
      const host = { ...nodeHost({ demoBackend: createDemoBackend }), env: {}, isTTY: false };
      const command = write ? ["camera.sd_recording.set", "--confirm"] : ["camera.sd.get"];
      const code = await runCli(["run", "--demo", ...command, "--params", JSON.stringify(write ? params : { camera }), "--format", format],
        { stdout: s => { output += s; }, stderr: s => { throw new Error(s); } }, host);
      expect(code).toBe(0);
      const mode = write ? "events_only" : "continuous";
      if (format === "table") {
        expect(output).toMatch(/FREE MB\s+availability\s+read_only\s+value\s+41300/);
        expect(output).toMatch(new RegExp("value\\s+" + mode));
      } else expect(JSON.parse(output)).toMatchObject({ ok: true, result: { camera, fields: { mode: { value: mode } } } });
    }
  }
});

it("offers MCP only permitted tools, validates typed choices and requires explicit confirmation", async () => {
  const settings = memorySettings({ mcpAccess: "read" });
  const access = accessControl(settings, "mcp");
  const engine = createEngine({ backends: [createDemoBackend()], surface: "mcp", settings, authorize: access.authorize });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const name = "camera_sd_recording_set";
    const read = { name: "camera_sd_get", arguments: { camera } };
    const { tools } = await client.listTools();
    expect(tools.find(t => t.name === read.name)?.annotations?.readOnlyHint).toBe(true);
    expect(tools.some(t => t.name === name)).toBe(false);
    expect((await client.callTool(read)).structuredContent).toMatchObject({ fields: { cardRevision: { value: 1 } } });
    await settings.update({ mcpAccess: "changes" });
    expect((await client.listTools()).tools.find(t => t.name === name)?.inputSchema.properties).toMatchObject({
      expected: { type: "object" }, mode: { enum: ["continuous", "events_only"] }, confirm: { type: "boolean" },
    });
    expect(JSON.stringify(await client.callTool({ name, arguments: params }))).toContain("needs_confirm");
    const result = await client.callTool({ name, arguments: { ...params, confirm: true } });
    expect(result.structuredContent).toMatchObject({ fields: { mode: { value: "events_only" } } });
    await settings.update({ mcpAccess: "off" });
    expect((await client.callTool(read)).isError).toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
});
