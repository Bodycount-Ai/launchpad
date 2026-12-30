import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const getTradeSupport = vi.fn();
const getTokenNames = vi.fn();
vi.mock("@/server/trade", () => ({
  getTradeSupport: (...a: unknown[]) => getTradeSupport(...a),
  getTokenNames: (...a: unknown[]) => getTokenNames(...a),
}));

import { loadNewToken } from "./new-token";

const TOKEN = "0x1111111111111111111111111111111111111111" as const;
const access = {} as never;
const block = { number: 7, hash: `0x${"a".repeat(64)}`, timestamp: 1 };
const supported = {
  status: "supported",
  token: TOKEN,
  block,
  tax: { buyRate: 1_500_000, sellRate: 3_000_000, rateScale: 100_000_000 },
  effectiveBuy: { quoteRate: "1", burnRate: "0", surchargeRate: "0", exactOutputRestricted: false },
};

beforeEach(() => vi.clearAllMocks());

describe("loadNewToken", () => {
  it("describes a chain-verified token, with its rates as percentages", async () => {
    getTradeSupport.mockResolvedValue(supported);
    getTokenNames.mockResolvedValue({ name: "Frog", symbol: "FRG" });
    expect(await loadNewToken(access, TOKEN)).toEqual({
      kind: "on_chain",
      address: TOKEN,
      name: "Frog",
      symbol: "FRG",
      tax: { buyPercent: 1.5, sellPercent: 3 },
      surchargeActive: false,
      block,
    });
  });
  it("sanitises the token's own text, and shows nothing for a blank or failed read", async () => {
    getTradeSupport.mockResolvedValue({
      ...supported,
      effectiveBuy: { ...supported.effectiveBuy, surchargeRate: "99" },
    });
    getTokenNames.mockResolvedValue({ name: "Fr\u200Bog\u202E", symbol: "   " });
    const view = await loadNewToken(access, TOKEN);
    expect(view).toMatchObject({
      kind: "on_chain",
      name: "Frog",
      symbol: null,
      surchargeActive: true,
    });
    getTokenNames.mockResolvedValue(null);
    expect(await loadNewToken(access, TOKEN)).toMatchObject({ name: null, symbol: null });
  });
  it("is not found when the chain says the token is not a Clanker v5 token", async () => {
    getTradeSupport.mockResolvedValue({ status: "unsupported", token: TOKEN, reason: "x", block });
    expect(await loadNewToken(access, TOKEN)).toEqual({ kind: "not_found" });
    expect(getTokenNames).not.toHaveBeenCalled();
  });
  it("asks to retry only for passing Base faults", async () => {
    for (const reason of ["busy", "rpc_unavailable", "rpc_disagreement", "block_reorged"]) {
      getTradeSupport.mockResolvedValue({ status: "unverifiable", token: TOKEN, reason });
      expect(await loadNewToken(access, TOKEN)).toEqual({ kind: "unverifiable" });
    }
    for (const reason of ["fixture_mode", "insufficient_endpoints", "registry_mismatch"]) {
      getTradeSupport.mockResolvedValue({ status: "unverifiable", token: TOKEN, reason });
      expect(await loadNewToken(access, TOKEN)).toEqual({ kind: "not_found" });
    }
  });
});
