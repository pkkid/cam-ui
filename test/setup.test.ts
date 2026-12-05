import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLOCKED_MESSAGE, isWyzeHost } from "./setup";

describe("fetch guard", () => {
  it("blocks Wyze's real hosts before any request is sent", async () => {
    await expect(fetch("https://auth-prod.api.wyze.com/api/user/login")).rejects.toThrow(BLOCKED_MESSAGE);
    await expect(fetch(new URL("https://API.WYZECAM.COM/app/v2/home_page/get_object_list"), { method: "POST" })).rejects.toThrow(BLOCKED_MESSAGE);
    await expect(fetch(new Request("https://wyze-mars-service.wyzecam.com/x"))).rejects.toThrow(BLOCKED_MESSAGE);
    await expect(fetch("https://app-core.cloud.wyze.com./x")).rejects.toThrow(BLOCKED_MESSAGE);
    await expect(fetch("https://wyze.com/")).rejects.toThrow(BLOCKED_MESSAGE);
  });

  it("does not match hosts that only look like Wyze", () => {
    expect(isWyzeHost("https://notwyze.com/")).toBe(false);
    expect(isWyzeHost("https://wyze.com.example.org/")).toBe(false);
    expect(isWyzeHost("http://127.0.0.1:8080/app/v2")).toBe(false);
    expect(isWyzeHost("not a url")).toBe(false);
  });

  describe("local requests", () => {
    const server = createServer((_req, res) => res.end("ok"));
    let origin = "";
    beforeAll(async () => {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

    it("pass through to the fake server", async () => {
      const res = await fetch(`${origin}/app/v2/home_page/get_object_list`);
      expect(await res.text()).toBe("ok");
    });
  });
});
