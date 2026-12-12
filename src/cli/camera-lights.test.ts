import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { PLAIN, settingsFixtures } from "../../test/fake-wyze/fixtures";
import { lamps, echoOnly } from "../../test/fake-wyze/lights";
import { PATHS, startFakeWyze } from "../../test/fake-wyze/server";
import { accessControl } from "../core/access";
import type { Backend } from "../core/backend";
import { createWyzeBackend } from "../core/brands/wyze/backend";
import { createDemoBackend } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import { nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

const id = "camera.light_policy.set";
const expected = { brightness: "high", mode: "auto", trigger: "custom", custom: ["person", "vehicle"] };
const edit = { expected, policy: { ...expected, mode: "manual" } };

async function cli(backend: Backend, command: string, params: object, ...flags: string[]) {
  let out = "";
  const collect = (s: string) => { out += s; };
  const host = { ...nodeHost(), env: {}, isTTY: false, createEngine: () => createEngine({ backends: [backend], surface: "cli" }) };
  const code = await runCli(["run", command, "--params", JSON.stringify(params), ...flags], { stdout: collect, stderr: collect }, host);
  return { code, out };
}

async function mcp(backend: Backend, check: (client: Client, settings: ReturnType<typeof memorySettings>) => Promise<void>) {
  const settings = memorySettings({ mcpAccess: "changes" });
  const access = accessControl(settings, "mcp");
  const engine = createEngine({ backends: [backend], surface: "mcp", settings, authorize: access.authorize });
  const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
  const client = new Client({ name: "lighting-test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    await check(client, settings);
  } finally {
    await client.close();
    await server.close();
  }
}

it("prints the confirmed policy in CLI table and JSON output", async () => {
  const backend = createDemoBackend();
  const params = { camera: "Driveway", ...edit };
  expect((await cli(backend, id, params)).code).toBe(3);
  const result = await cli(backend, id, params, "--confirm", "--format", "table");
  expect(result.code).toBe(0);
  expect(result.out).toContain("person, friendly_face, pet, vehicle, package, other_motion");
  expect(result.out).toMatch(/MODE\s+choices\s+auto, manual\s+availability\s+supported\s+value\s+manual/);
  const json = await cli(backend, "camera.settings.get", { camera: "Driveway", group: "lights" }, "--format", "json");
  expect(JSON.parse(json.out)).toMatchObject({ ok: true, result: { fields: { mode: { value: "manual" }, spotlight: { value: false } } } });
});

it("exposes typed inputs and honors MCP confirmation and permission changes", async () => {
  await mcp(createDemoBackend(), async (client, settings) => {
    const name = "camera_light_policy_set";
    const args = { camera: "Driveway", ...edit };
    const tools = async () => (await client.listTools()).tools.find(t => t.name === name);
    expect((await tools())?.inputSchema.properties).toMatchObject({
      policy: { properties: { brightness: { enum: ["low", "high"] }, trigger: { enum: ["all_motion", "smart", "custom"] } } },
      expected: { type: "object" }, confirm: { type: "boolean" },
    });
    expect(JSON.stringify(await client.callTool({ name, arguments: args }))).toContain("needs_confirm");
    const call = () => client.callTool({ name, arguments: { ...args, confirm: true } });
    expect((await call()).structuredContent).toMatchObject({ fields: { mode: { value: "manual" }, spotlight: { value: false } } });
    await settings.update({ mcpAccess: "read" });
    expect(await tools()).toBeUndefined();
    expect((await call()).isError).toBe(true);
  });
});

it("refuses both echo-only lamps and their policies via CLI and MCP with zero Wyze writes", async () => {
  const fake = await startFakeWyze(settingsFixtures());
  try {
    let data: Record<string, unknown> | null = null;
    const backend = createWyzeBackend({ hosts: fake.hosts, secrets: {
      load: async () => data, storage: async () => "memory",
      save: async next => { data = structuredClone(next); return "memory"; },
      clear: async () => { data = null; },
    } });
    const { email, password, keyId, apiKey } = PLAIN;
    await backend.login({ email, password, keyId, apiKey });
    await mcp(backend, async client => {
      for (const lamp of lamps) {
        echoOnly(fake, lamp, true);
        const camera = lamp.kind === "spotlight" ? "Hallway" : "Patio";
        for (const [command, args] of [
          [`camera.${lamp.kind}.set`, { camera, on: true }],
          [id, { camera, ...edit }],
          ["camera.settings.get", { camera, group: "lights" }],
        ] as const) {
          expect(await cli(backend, command, args)).toMatchObject({ code: 7, out: expect.stringContaining("not_supported") });
          const response = await client.callTool({ name: command.replaceAll(".", "_"), arguments: args });
          expect(response.isError).toBe(true);
          expect(JSON.stringify(response.content)).toContain("not_supported");
          expect(JSON.stringify(response.content)).not.toMatch(/P1056|P1063|fake-key|wyze:\/\//);
        }
      }
    });
    expect(fake.count(PATHS.setProperty)).toBe(0);
    expect(fake.count(PATHS.runAction)).toBe(0);
  } finally {
    await fake.close();
  }
});
