import { afterEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ENV_VAR } from "@/server/providers/fixture-mode";
import { FORK_CHAIN_ID_VAR, FORK_URL_VAR } from "./fork";
import {
  MAINNET_TRADING_ON,
  MAINNET_TRADING_VAR,
  MainnetTradingConfigError,
  assertMainnetTradingAllowed,
  mainnetTradingEnabled,
  parseMainnetTrading,
} from "./mainnet";

/** Base mainnet trading: off unless set to exactly "enabled", never with fork mode or fixtures. */
const on = (extra: Record<string, string | undefined> = {}) => ({
  [MAINNET_TRADING_VAR]: MAINNET_TRADING_ON,
  ...extra,
});

afterEach(() => vi.unstubAllEnvs());

describe("parseMainnetTrading", () => {
  it("is off when unset or blank", () => {
    expect(parseMainnetTrading({})).toEqual({ mode: "off" });
    expect(parseMainnetTrading({ [MAINNET_TRADING_VAR]: "" })).toEqual({ mode: "off" });
    expect(parseMainnetTrading({ [MAINNET_TRADING_VAR]: "   " })).toEqual({ mode: "off" });
  });

  it('is on only for exactly "enabled"', () => {
    expect(MAINNET_TRADING_ON).toBe("enabled");
    expect(parseMainnetTrading(on())).toEqual({ mode: "on" });
  });

  it.each(["1", "true", "yes", "on", "Enabled", "ENABLED", " enabled", "enabled ", "enable"])(
    "treats %j as a misconfiguration, never as on",
    (value) => {
      expect(parseMainnetTrading({ [MAINNET_TRADING_VAR]: value })).toEqual({ mode: "invalid" });
    },
  );
});

describe("assertMainnetTradingAllowed", () => {
  it("allows off, and on by itself (production included: it is the launch switch)", () => {
    expect(() => assertMainnetTradingAllowed({})).not.toThrow();
    expect(() => assertMainnetTradingAllowed(on())).not.toThrow();
    expect(() => assertMainnetTradingAllowed(on({ NODE_ENV: "production" }))).not.toThrow();
  });

  it("refuses a value that is not exactly enabled", () => {
    expect(() => assertMainnetTradingAllowed({ [MAINNET_TRADING_VAR]: "true" })).toThrow(
      MainnetTradingConfigError,
    );
  });

  it.each([
    ["the fork URL", { [FORK_URL_VAR]: "http://127.0.0.1:8545" }],
    ["the fork chain id", { [FORK_CHAIN_ID_VAR]: "31337" }],
    ["both fork variables", { [FORK_URL_VAR]: "http://127.0.0.1:8545", [FORK_CHAIN_ID_VAR]: "1" }],
  ])("refuses to combine with %s", (_label, extra) => {
    expect(() => assertMainnetTradingAllowed(on(extra))).toThrow(/fork mode/);
  });

  it("refuses to combine with recorded fixtures", () => {
    expect(() => assertMainnetTradingAllowed(on({ [FIXTURE_ENV_VAR]: "1" }))).toThrow(/fixture/);
  });
});

describe("mainnetTradingEnabled", () => {
  it("is false unless validly on, and never throws", () => {
    expect(mainnetTradingEnabled({})).toBe(false);
    expect(mainnetTradingEnabled({ [MAINNET_TRADING_VAR]: "1" })).toBe(false);
    expect(mainnetTradingEnabled(on({ [FORK_URL_VAR]: "http://127.0.0.1:8545" }))).toBe(false);
    expect(mainnetTradingEnabled(on({ [FIXTURE_ENV_VAR]: "1" }))).toBe(false);
    expect(mainnetTradingEnabled(on())).toBe(true);
  });

  it("reads process.env by default", () => {
    vi.stubEnv(MAINNET_TRADING_VAR, undefined as unknown as string);
    expect(mainnetTradingEnabled()).toBe(false);
    vi.stubEnv(MAINNET_TRADING_VAR, MAINNET_TRADING_ON);
    vi.stubEnv(FORK_URL_VAR, undefined as unknown as string);
    vi.stubEnv(FORK_CHAIN_ID_VAR, undefined as unknown as string);
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    expect(mainnetTradingEnabled()).toBe(true);
  });
});

describe("startup", () => {
  it("stops the server from starting on a bad value or a combination with fork mode", async () => {
    const { enforceStartupConfig } = await import("../startup");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    vi.stubEnv(FORK_URL_VAR, undefined as unknown as string);
    vi.stubEnv(FORK_CHAIN_ID_VAR, undefined as unknown as string);

    vi.stubEnv(MAINNET_TRADING_VAR, "yes");
    const exit = vi.fn();
    expect(() => enforceStartupConfig(exit)).toThrow(MainnetTradingConfigError);
    expect(exit).toHaveBeenCalledWith(1);

    vi.stubEnv(MAINNET_TRADING_VAR, MAINNET_TRADING_ON);
    // Outside production, so fork mode itself is allowed and only the combination is refused.
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv(FORK_URL_VAR, "http://127.0.0.1:8545");
    vi.stubEnv(FORK_CHAIN_ID_VAR, "31337");
    const exit2 = vi.fn();
    expect(() => enforceStartupConfig(exit2)).toThrow(MainnetTradingConfigError);
    expect(exit2).toHaveBeenCalledWith(1);
    log.mockRestore();
  });

  it("starts a production server with mainnet trading on, and with it off", async () => {
    const { enforceStartupConfig } = await import("../startup");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv(FIXTURE_ENV_VAR, undefined as unknown as string);
    vi.stubEnv(FORK_URL_VAR, undefined as unknown as string);
    vi.stubEnv(FORK_CHAIN_ID_VAR, undefined as unknown as string);
    for (const value of [undefined, MAINNET_TRADING_ON]) {
      vi.stubEnv(MAINNET_TRADING_VAR, value as unknown as string);
      const exit = vi.fn();
      expect(() => enforceStartupConfig(exit)).not.toThrow();
      expect(exit).not.toHaveBeenCalled();
    }
  });
});
