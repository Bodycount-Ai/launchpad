import { beforeEach, describe, expect, it, vi } from "vitest";

let requestHeaders = new Headers();
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));

beforeEach(() => {
  vi.resetModules(); // fresh limiter per test
  requestHeaders = new Headers();
});

async function load() {
  return (await import("./page-guard")).guardPage;
}

describe("guardPage", () => {
  it("allows requests up to the limit and then refuses with a retry time", async () => {
    const guardPage = await load();
    const results = [];
    for (let i = 0; i < 61; i++) results.push(await guardPage());
    expect(results.slice(0, 60).every((r) => r.allowed)).toBe(true);
    const last = results[60];
    expect(last.allowed).toBe(false);
    expect(!last.allowed && last.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });
  it("limits per client when a trusted client header is configured", async () => {
    vi.stubEnv("TRUSTED_PROXY_HEADER", "x-real-ip");
    const guardPage = await load();
    requestHeaders = new Headers({ "x-real-ip": "203.0.113.1" });
    for (let i = 0; i < 60; i++) await guardPage();
    expect((await guardPage()).allowed).toBe(false);
    requestHeaders = new Headers({ "x-real-ip": "203.0.113.2" });
    expect((await guardPage()).allowed).toBe(true);
    vi.unstubAllEnvs();
  });
  it("returns proof of access only when allowed", async () => {
    const guardPage = await load();
    const r = await guardPage();
    expect(r.allowed && typeof r.access).toBe("object");
  });
  it("fails loudly in production when the client header is not configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TRUSTED_PROXY_HEADER", "");
    const guardPage = await load();
    await expect(guardPage()).rejects.toThrow(/TRUSTED_PROXY_HEADER/);
    vi.unstubAllEnvs();
  });
});
