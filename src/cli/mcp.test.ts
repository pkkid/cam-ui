/**
 * `cam-ui mcp` on a live host, through the same path as the app: runCli asks
 * the host for the `mcp` engine, and the host returns it with the grant it
 * enforces (src/main/index.ts `buildEngine`), so tools/list follows the
 * level and switches set in the window. The live backend is stubbed with the
 * demo fixtures in a throwaway user data dir; nothing reaches Wyze.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { version } from "../../package.json";
import { accessControl } from "../core/access";
import { createDemoBackend } from "../core/demo";
import { createEngine, memorySettings } from "../core/engine";
import type { AppSettings } from "../core/model";
import { fileSettings } from "../core/settings";
import { type CliHost, nodeHost, runCli } from "./index";
import { createMcpServer } from "./mcp";

type ListedTool = { name: string; annotations?: { readOnlyHint?: boolean } };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cam-ui-m4.4-fix-mcp-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A live host as the Electron one builds it: the engine enforces `accessControl` and returns its grant beside it. */
function liveHost(): CliHost {
  return {
    ...nodeHost(),
    env: {},
    createEngine({ mode, surface, userDataDir }) {
      if (mode !== "live" || !userDataDir) throw new Error("expected a live run with a user data dir");
      const settings = fileSettings(join(userDataDir, "settings.json"));
      const access = accessControl(settings, surface);
      const engine = createEngine({
        backends: [createDemoBackend()],
        settings,
        surface,
        authorize: access.authorize,
        host: { version, configDir: userDataDir, demo: false },
      });
      return { engine, grant: access.grant };
    },
  };
}

/** Runs `cam-ui mcp` over swapped stdio, lists the tools once, then closes stdin. */
async function listTools(argv: string[], host: CliHost): Promise<{ tools: ListedTool[]; stderr: string; code: number }> {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  vi.spyOn(process, "stdin", "get").mockReturnValue(stdin as unknown as typeof process.stdin);
  vi.spyOn(process, "stdout", "get").mockReturnValue(stdout as unknown as typeof process.stdout);
  let stderr = "";
  const exited = runCli(argv, { stdout: () => undefined, stderr: (t) => void (stderr += t) }, host);

  const replies = new Map<number, (msg: { result: unknown }) => void>();
  let buffered = "";
  stdout.on("data", (chunk: Buffer) => {
    buffered += String(chunk);
    let nl = buffered.indexOf("\n");
    while (nl >= 0) {
      const msg = JSON.parse(buffered.slice(0, nl)) as { id?: number; result: unknown };
      buffered = buffered.slice(nl + 1);
      if (typeof msg.id === "number") replies.get(msg.id)?.(msg);
      nl = buffered.indexOf("\n");
    }
  });
  const request = (id: number, method: string, params: object) =>
    new Promise<{ result: unknown }>((resolve) => {
      replies.set(id, resolve);
      stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  await request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const listed = (await request(2, "tools/list", {})).result as { tools: ListedTool[] };
  stdin.end();
  const code = await exited;
  return { tools: listed.tools, stderr, code };
}

async function live(settings: Partial<AppSettings>) {
  await writeFile(join(dir, "settings.json"), JSON.stringify(settings));
  return listTools(["mcp", "--user-data-dir", dir], liveHost());
}

const names = (tools: ListedTool[]) => tools.map((t) => t.name).sort();

describe("cam-ui mcp on a live host", () => {
  it("lists only read-only tools at Read only", async () => {
    const run = await live({ mcpAccess: "read", allowImages: true });
    expect(run.code).toBe(0);
    expect(run.tools.length).toBeGreaterThan(0);
    expect(run.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
    expect(names(run.tools)).toContain("camera_list");
    expect(names(run.tools)).not.toContain("camera_restart");
    expect(run.stderr).toMatch(/serving \d+ tools on stdio \(access: read, secrets hidden\)/);
  });

  it("lists no tools at Off", async () => {
    const run = await live({ mcpAccess: "off" });
    expect(run.tools).toEqual([]);
    expect(run.stderr).toContain("serving 0 tools on stdio (access: off, secrets hidden, images off)");
  });

  it("hides camera.snapshot while Allow camera images is off", async () => {
    const run = await live({ mcpAccess: "full", allowImages: false });
    expect(names(run.tools)).not.toContain("camera_snapshot");
    expect(names(run.tools)).toContain("camera_restart");
    expect(run.stderr).toContain("images off");
  });

  it("lists everything at Full access with images and secrets on, as demo does (less its demo-only tools)", async () => {
    const run = await live({ mcpAccess: "full", allowImages: true, revealSecrets: true });
    const demo = await listTools(["mcp", "--demo"], { ...nodeHost(), env: {} });
    expect(names(run.tools)).toContain("camera_snapshot");
    expect(names(run.tools)).toEqual(names(demo.tools).filter((n) => !n.startsWith("demo_")));
    expect(run.stderr).toMatch(/serving \d+ tools on stdio\n$/);
  });
});

describe("event.get over MCP", () => {
  const CLIPS = join(import.meta.dirname, "..", "..", "test", "fixtures", "demo");

  /** Calls event.get through a connected client on a limited mcp engine, with Allow camera images on or off. */
  async function eventGet(allowImages: boolean) {
    const settings = memorySettings({ mcpAccess: "full", allowImages });
    const access = accessControl(settings, "mcp");
    const engine = createEngine({
      backends: [createDemoBackend({ clipsDir: CLIPS })],
      settings,
      surface: "mcp",
      authorize: access.authorize,
      host: { version, demo: false },
    });
    const server = createMcpServer(engine, { grant: access.grant, watchMs: 0 });
    const client = new Client({ name: "test", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const listed = await client.callTool({ name: "event_list", arguments: { limit: 1 } });
      const first = (listed.structuredContent as { result: { id: string }[] }).result[0];
      return await client.callTool({ name: "event_get", arguments: { event: first?.id } });
    } finally {
      await client.close();
      await server.close();
    }
  }

  it("answers the thumbnail as an image block, with no base64 in text or structured content", async () => {
    const res = await eventGet(true);
    const content = res.content as { type: string; data?: string; mimeType?: string; text?: string }[];
    expect(content.map((c) => c.type)).toEqual(["image", "text"]);
    const [image, text] = content;
    expect(image?.mimeType).toBe("image/png");
    expect(Buffer.from(image?.data ?? "", "base64").subarray(1, 4).toString()).toBe("PNG");
    const meta = JSON.parse(text?.text ?? "{}") as Record<string, unknown>;
    expect(meta).not.toHaveProperty("data");
    expect(meta).not.toHaveProperty("mimeType");
    expect(meta).toMatchObject({ thumbnail: expect.stringMatching(/^cam-media:\/\/event\//) });
    expect(res.structuredContent).toBeUndefined();
    // The bytes appear once in the whole reply: in the image block.
    expect(JSON.stringify(res).split(image?.data ?? "-").length).toBe(2);
  });

  it("answers no picture while Allow camera images is off", async () => {
    const res = await eventGet(false);
    const content = res.content as { type: string; text?: string }[];
    expect(content.map((c) => c.type)).toEqual(["text"]);
    expect(res.structuredContent).not.toHaveProperty("data");
    expect(JSON.parse(content[0]?.text ?? "{}")).not.toHaveProperty("data");
  });
});
