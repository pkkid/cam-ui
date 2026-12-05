/**
 * The CLI and MCP surfaces stream through the host's stream server
 * (src/main/streamd.ts), injected into `nodeHost`: started only when a
 * command needs it, stopped on exit, and the simulated fallback with one log
 * line when the binary is missing. The fake stream server stands in for
 * `cam-ui-streamd`.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type CliHost, cliMain, nodeHost, runCli } from "../../src/cli";
import { createMcpServer } from "../../src/cli/mcp";
import type { StreamStatus } from "../../src/core/model";
import { createStreamdHost, MISSING_STREAMD, type StreamdHost } from "../../src/main/streamd";
import { FAKE_STREAMD } from "../fake-streamd/server";

const hosts: StreamdHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.stopAll()));
});

/** A stream host whose binary is the fake server (20 fps, 1920x1080 for every live camera). */
const fakeStreamd = (): StreamdHost => {
  const host = createStreamdHost({ command: process.execPath, log: () => {}, client: { args: [FAKE_STREAMD, "--mode", "normal"], backoffMs: () => 20 } });
  hosts.push(host);
  return host;
};

const capture = () => {
  const out = { stdout: "", stderr: "" };
  return { out, io: { stdout: (t: string) => void (out.stdout += t), stderr: (t: string) => void (out.stderr += t) } };
};

const running = (host: StreamdHost) => host.clients.filter((c) => c.process.status === "running").length;

describe("nodeHost with the stream server", () => {
  it("does not start it for a command that never asks for a stream", async () => {
    const streams = fakeStreamd();
    const { io } = capture();
    expect(await runCli(["--demo", "--format", "json", "run", "app.settings.get"], io, nodeHost({ streams }))).toBe(0);
    expect(running(streams)).toBe(0);
  });

  it("answers stream.status from the server, and close stops it", async () => {
    const streams = fakeStreamd();
    const host = nodeHost({ streams });
    const { out, io } = capture();
    expect(await runCli(["--demo", "--format", "json", "run", "stream.status"], io, host)).toBe(0);
    const live = (JSON.parse(out.stdout) as { result: StreamStatus[] }).result.filter((s) => s.state === "live");
    expect(live.length).toBeGreaterThan(0);
    for (const s of live) expect(s).toMatchObject({ fps: 20, width: 1920, height: 1080 });
    const pid = streams.clients[0]?.process.pid;
    expect(pid).toBeTypeOf("number");

    await host.close?.();
    expect(running(streams)).toBe(0);
    expect(() => process.kill(pid!, 0)).toThrow();
  });

  it("serves MCP stream_status from the server", async () => {
    const streams = fakeStreamd();
    const engine = await nodeHost({ streams }).createEngine({ mode: "demo", surface: "mcp", userDataDir: null });
    const server = createMcpServer(engine, { watchMs: 0 });
    const client = new Client({ name: "M2.5-fix", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const res = await client.callTool({ name: "stream_status", arguments: {} });
    const live = ((res.structuredContent as { result: StreamStatus[] }).result ?? []).filter((s) => s.state === "live");
    expect(live.length).toBeGreaterThan(0);
    for (const s of live) expect(s).toMatchObject({ fps: 20, width: 1920 });
    expect(running(streams)).toBe(1);
    await client.close();
  });

  it("falls back to simulated status with one log line when the binary is missing", async () => {
    const log = vi.fn();
    const streams = createStreamdHost({ command: null, log });
    const host = nodeHost({ streams });
    for (let i = 0; i < 2; i++) {
      const { out, io } = capture();
      expect(await runCli(["--demo", "--format", "json", "run", "stream.status"], io, host)).toBe(0);
      expect((JSON.parse(out.stdout) as { result: StreamStatus[] }).result.length).toBeGreaterThan(0);
    }
    // One line per engine (each runCli builds one), never on stdout.
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(`[cam-ui] ${MISSING_STREAMD}`);
    expect(streams.clients).toHaveLength(0);
  });
});

describe("cliMain", () => {
  it("closes the host before it exits", async () => {
    const order: string[] = [];
    const host: CliHost = { ...nodeHost(), close: async () => void order.push("close") };
    const before = new Set(process.listeners("SIGINT"));
    const write = vi.spyOn(process.stdout, "write").mockImplementation(((_c: unknown, cb?: () => void) => (cb?.(), true)) as typeof process.stdout.write);
    try {
      await cliMain(["--version"], host, (code) => void order.push(`exit ${code}`));
    } finally {
      write.mockRestore();
      for (const l of process.listeners("SIGINT")) if (!before.has(l)) process.off("SIGINT", l);
    }
    expect(order).toEqual(["close", "exit 0"]);
  });
});
