import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { accessControl } from "../core/access";
import { auditHook, memoryAudit } from "../core/audit";
import { createDemoBackend, DEMO_IDS } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import type { SettingsSnapshot } from "../core/model";
import { nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

const camera = DEMO_IDS.nursery;
const params = { camera, group: "pan" };

it("shows waypoints in table and JSON, requires --confirm and blocks CLI zone edits during a scan", async () => {
  const backend = createDemoBackend();
  const host = { ...nodeHost({ demoBackend: () => backend }), env: {}, isTTY: false };
  const cli = async (id: string, args: unknown, format = "json", ...extra: string[]) => {
    let output = "";
    const print = (s: string) => { output += s; };
    await runCli(["run", "--demo", id, "--params", JSON.stringify(args), "--format", format, ...extra],
      { stdout: print, stderr: print }, host);
    return format === "json" ? JSON.parse(output) : output;
  };
  expect(await cli("camera.settings.get", params, "table")).toContain("Crib, Door, Window");
  const snapshot = (await cli("camera.settings.get", params)).result;
  expect(snapshot.fields.waypoints.value).toEqual(["Crib", "Door", "Window"]);
  const args = { camera, expected: snapshot.revision, enabled: true };
  expect(await cli("camera.ptz_scan.set", args)).toMatchObject({ ok: false, error: { code: "needs_confirm" } });
  expect(await cli("camera.ptz_scan.set", args, "json", "--confirm")).toMatchObject({ ok: true, result: { zoneEnabled: false } });
  const zone = (await cli("camera.settings.get", { camera, group: "zone" })).result;
  expect(await cli("camera.detection_zone.set", zoneEdit(zone), "json", "--confirm")).toMatchObject({ ok: false, error: { code: "not_supported" } });
});

function zoneEdit(zone: SettingsSnapshot<"zone">) {
  if (!("value" in zone.fields.mask)) throw new Error("Missing saved mask.");
  const { value: mask } = zone.fields.mask;
  return { camera, mask, enabled: true, expected: { view: zone.view, mask, enabled: false } };
}

it("publishes Pan schemas, respects MCP grants and protects the zone even with confirmation", async () => {
  const settings = memorySettings({ mcpAccess: "changes" });
  const access = accessControl(settings, "mcp");
  const log = memoryAudit();
  const engine = createEngine({ backends: [createDemoBackend()], surface: "mcp", settings, authorize: access.authorize, onExecuted: auditHook(log) });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    const name = "camera_ptz_scan_set";
    const tool = (await client.listTools()).tools.find(t => t.name === name)!;
    expect(tool.inputSchema.required).toEqual(["camera", "expected", "enabled"]);
    const snapshot = (await client.callTool({ name: "camera_settings_get", arguments: params })).structuredContent as SettingsSnapshot<"pan">;
    const args = { camera, expected: snapshot.revision, enabled: true };
    const malformed = await client.callTool({ name: "camera_ptz_home_position_set",
      arguments: { camera, expected: snapshot.revision, position: "wyze://planted" } });
    expect(malformed.isError).toBe(true);
    expect(JSON.stringify([malformed, log.entries])).not.toContain("planted");
    const call = (input: Record<string, unknown>) => client.callTool({ name, arguments: input });
    expect(JSON.stringify(await call(args))).toContain("needs_confirm");
    expect((await call({ ...args, confirm: true })).structuredContent).toMatchObject({ zoneEnabled: false });
    const zone = (await client.callTool({ name: "camera_settings_get", arguments: { camera, group: "zone" } })).structuredContent as SettingsSnapshot<"zone">;
    const edit = zoneEdit(zone);
    const blocked = await client.callTool({ name: "camera_detection_zone_set", arguments: { ...edit, confirm: true } });
    expect(JSON.stringify(blocked)).toContain("not_supported");
    expect(JSON.stringify(log.entries)).not.toContain(edit.mask);
    await settings.update({ mcpAccess: "read" });
    expect((await client.listTools()).tools.some(t => t.name === name)).toBe(false);
    expect((await call(args)).isError).toBe(true);
  } finally {
    await client.close();
    await server.close();
  }
});
