import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { accessControl } from "../core/access";
import { auditHook, memoryAudit } from "../core/audit";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import type { SettingsSnapshot } from "../core/model";
import { valuesOf } from "../core/settings-groups/camera-rules";
import { nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

const camera = DEMO_IDS.driveway;
const params = { camera, group: "rules" };

it("prints every offered choice and saves a confirmed draft through the CLI", async () => {
  const backend = createDemoBackend();
  const host = { ...nodeHost({ demoBackend: () => backend }), env: {}, isTTY: false };
  const cli = async (id: string, args: unknown, format = "json", ...extra: string[]) => {
    let output = "";
    const print = (s: string) => { output += s; };
    await runCli(["run", "--demo", id, "--params", JSON.stringify(args), "--format", format, ...extra],
      { stdout: print, stderr: print }, host);
    return format === "json" ? JSON.parse(output) : output;
  };
  expect(await cli("camera.settings.get", params, "table")).toContain("person, friendly_face, pet, vehicle, package, other_motion, sound");
  const expected = valuesOf((await cli("camera.settings.get", params)).result.fields)!;
  const args = { camera, expected, value: { ...expected, notify: [] } };
  expect(await cli("camera.rules.set", args)).toMatchObject({ ok: false, error: { code: "needs_confirm" } });
  expect(await cli("camera.rules.set", args, "json", "--confirm")).toMatchObject({ ok: true, result: { fields: { notify: { value: [] } } } });
});

it("exposes bounded rule types through MCP, honors live grants and keeps injected secrets out of the audit and errors", async () => {
  const settings = memorySettings({ mcpAccess: "changes" });
  const access = accessControl(settings, "mcp");
  const log = memoryAudit();
  const engine = createEngine({ backends: [createDemoBackend()], surface: "mcp", settings, authorize: access.authorize, onExecuted: auditHook(log) });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const name = "camera_rules_set";
    const tool = (await client.listTools()).tools.find(t => t.name === name)!;
    expect(tool.inputSchema.required).toEqual(["camera", "expected", "value"]);
    expect(JSON.stringify(tool.inputSchema)).toContain("friendly_face");
    const snapshot = (await client.callTool({ name: "camera_settings_get", arguments: params })).structuredContent as SettingsSnapshot<"rules">;
    const expected = valuesOf(snapshot.fields)!;
    const args = { camera, expected, value: { ...expected, motion: false } };
    const call = (input: Record<string, unknown>) => client.callTool({ name, arguments: input });
    const malformed = await call({ ...args, value: { ...expected, notify: ["wyze://planted"] } });
    expect(malformed.isError).toBe(true);
    expect(JSON.stringify([malformed, log.entries])).not.toContain("planted");
    expect(JSON.stringify(await call(args))).toContain("needs_confirm");
    expect((await call({ ...args, confirm: true })).structuredContent).toMatchObject({ fields: { motion: { value: false } } });
    await settings.update({ mcpAccess: "read" });
    expect((await client.listTools()).tools.some(t => t.name === name)).toBe(false);
    expect((await call(args)).isError).toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
});
