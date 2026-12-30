import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ENV_VAR } from "@/server/providers/fixture-mode";
import {
  FORK_CHAIN_ID_VAR,
  FORK_URL_VAR,
  ForkModeConfigError,
  assertForkModeAllowed,
  parseForkConfig,
  readForkConfig,
} from "./fork";

/** Phase 4.5b PR A: fork mode is a local, non-Base, non-production switch only. */
const env = (url?: string, id?: string, extra: Record<string, string> = {}) => ({
  [FORK_URL_VAR]: url,
  [FORK_CHAIN_ID_VAR]: id,
  ...extra,
});

afterEach(() => vi.unstubAllEnvs());

describe("parseForkConfig", () => {
  it("is off unless a variable is set", () => {
    expect(parseForkConfig({})).toEqual({ mode: "off" });
    expect(parseForkConfig(env("", "  "))).toEqual({ mode: "off" });
  });

  it.each([
    "http://127.0.0.1:8545",
    "http://localhost:8545/",
    "https://[::1]:8545",
    "http://LOCALHOST:1",
  ])("accepts a loopback URL: %s", (url) => {
    expect(parseForkConfig(env(url, "31337"))).toMatchObject({ mode: "fork", chainId: 31337 });
  });

  it.each([
    ["one variable only", env("http://127.0.0.1:8545")],
    ["the chain id only", env(undefined, "31337")],
    ["Base's chain id", env("http://127.0.0.1:8545", "8453")],
    ["a non-loopback host", env("http://10.0.0.5:8545", "31337")],
    ["a public host", env("https://base-mainnet.example.com", "31337")],
    ["a look-alike host", env("http://127.0.0.1.example.com:8545", "31337")],
    ["credentials in the URL", env("http://user:pw@127.0.0.1:8545", "31337")],
    ["a query", env("http://127.0.0.1:8545/?key=x", "31337")],
    ["a fragment", env("http://127.0.0.1:8545/#x", "31337")],
    ["a websocket URL", env("ws://127.0.0.1:8545", "31337")],
    ["not a URL", env("127.0.0.1:8545", "31337")],
    ["a hex chain id", env("http://127.0.0.1:8545", "0x7a69")],
    ["a zero chain id", env("http://127.0.0.1:8545", "0")],
    ["a leading zero", env("http://127.0.0.1:8545", "031337")],
    ["a chain id over 2^32-1", env("http://127.0.0.1:8545", "4294967296")],
  ])("is invalid with %s", (_, e) => {
    expect(parseForkConfig(e)).toEqual({ mode: "invalid" });
  });
});

describe("assertForkModeAllowed", () => {
  const good = env("http://127.0.0.1:8545", "31337");
  it("allows off anywhere, and a valid fork outside production", () => {
    expect(() => assertForkModeAllowed({ NODE_ENV: "production" })).not.toThrow();
    expect(() => assertForkModeAllowed({ ...good, NODE_ENV: "development" })).not.toThrow();
  });
  it("refuses a production server with either variable set", () => {
    for (const e of [
      good,
      env("http://127.0.0.1:8545"),
      env(undefined, "31337"),
      env("x", "8453"),
    ]) {
      expect(() => assertForkModeAllowed({ ...e, NODE_ENV: "production" })).toThrow(
        /production server/,
      );
    }
  });
  it("refuses an invalid configuration and fixture mode", () => {
    expect(() => assertForkModeAllowed(env("http://127.0.0.1:8545", "8453"))).toThrow(
      ForkModeConfigError,
    );
    expect(() => assertForkModeAllowed({ ...good, [FIXTURE_ENV_VAR]: "1" })).toThrow(/fixture/);
  });
  it("never puts the URL in the message", () => {
    try {
      assertForkModeAllowed(env("http://user:secret@127.0.0.1:8545", "31337"));
    } catch (e) {
      expect(String(e)).not.toContain("secret");
    }
  });
});

describe("readForkConfig", () => {
  it("reads process.env and fails closed in production", () => {
    vi.stubEnv(FORK_URL_VAR, "http://127.0.0.1:8545");
    vi.stubEnv(FORK_CHAIN_ID_VAR, "31337");
    vi.stubEnv("NODE_ENV", "test");
    expect(readForkConfig()).toMatchObject({ mode: "fork", chainId: 31337 });
    vi.stubEnv("NODE_ENV", "production");
    expect(() => readForkConfig()).toThrow(ForkModeConfigError);
  });

  it("stops a production server from starting", async () => {
    const { enforceStartupConfig } = await import("../startup");
    const exit = vi.fn();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    vi.stubEnv(FORK_URL_VAR, "http://127.0.0.1:8545");
    vi.stubEnv(FORK_CHAIN_ID_VAR, "31337");
    expect(() => enforceStartupConfig(exit)).toThrow(ForkModeConfigError);
    expect(exit).toHaveBeenCalledWith(1);
    expect(log.mock.calls[0]?.[0]).toMatch(/^Refusing to start: /);
    log.mockRestore();
  });
});
