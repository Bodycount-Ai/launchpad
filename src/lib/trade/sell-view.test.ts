import { describe, expect, it } from "vitest";
import {
  SELL_MISSING_TEXT,
  SELL_REFUSED_TEXT,
  parseSellPreviewResponse,
  parseSellerAddress,
} from "./sell-view";

const TOKEN = "0x" + "ab".repeat(20);
const SELLER = "0x" + "cd".repeat(20);
const policy = {
  maxTaxBps: 500,
  maxSurchargeBps: 0,
  maxPriceImpactBps: 1500,
  warnPriceImpactBps: 300,
  maxAmountInWei: "1000000000000000000",
};
const ASKED = { token: TOKEN, amountIn: "5000", slippageBps: 100, sender: SELLER };
const fees = { combinedBps: 200, quoteBps: 200, burnBps: 0, surchargeBps: 0 };
const readiness = {
  balance: "5000",
  tokenAllowanceToPermit2: "5000",
  permit2Allowance: { amount: "5000", expiration: 1_900_000_000, nonce: 0 },
  missing: [],
  ready: true,
};
// Shape-only test input (not market data): what the route's type promises.
const previewed = {
  status: "sell_previewed",
  token: TOKEN,
  side: "sell",
  sender: SELLER,
  block: { number: 1, hash: "0x" + "00".repeat(32), timestamp: 1 },
  validForSeconds: 15,
  quotedAt: 1_800_000_000,
  expiresAt: 1_800_000_015,
  deadline: 1_800_000_060,
  amountIn: "5000",
  expectedOut: "2000",
  minReceived: "1980",
  spotOut: "2100",
  slippageBps: 100,
  totalShortfallBps: 476.2,
  priceImpactBps: null,
  fees,
  policy,
  warnings: [],
  readiness,
  simulation: {
    control: "reproduced_quote",
    full: "succeeded",
    simulatedOut: "2000",
    endpoints: 2,
  },
};

describe("parseSellerAddress", () => {
  it("accepts a 0x address in any case and sends it lower-case", () => {
    expect(parseSellerAddress(` 0x${"AB".repeat(20)} `)).toBe(`0x${"ab".repeat(20)}`);
  });
  it.each(["", "0x1234", `0x${"g".repeat(40)}`, `0x${"0".repeat(40)}`, "ab".repeat(20)])(
    "rejects %j",
    (text) => {
      expect(parseSellerAddress(text)).toBeNull();
    },
  );
});

describe("parseSellPreviewResponse", () => {
  it("accepts the documented shape for the request that was made", () => {
    expect(parseSellPreviewResponse(previewed, ASKED)).toEqual(previewed);
  });

  it("accepts a seller that is not ready, with the full simulation skipped", () => {
    const notReady = {
      ...previewed,
      readiness: { ...readiness, missing: ["token_balance"], ready: false },
      simulation: { ...previewed.simulation, full: "skipped_not_ready" },
    };
    expect(parseSellPreviewResponse(notReady, ASKED)).toEqual(notReady);
  });

  it.each([
    ["another token", { token: "0x" + "ef".repeat(20) }],
    ["another seller", { sender: "0x" + "ef".repeat(20) }],
    ["another amount", { amountIn: "5001" }],
    ["another slippage", { slippageBps: 300 }],
    ["a buy", { side: "buy" }],
    ["a price-impact figure", { priceImpactBps: 12 }],
    ["an expiry that does not match", { expiresAt: 1_800_000_016 }],
    ["an unknown warning", { warnings: ["price_impact_above_warning"] }],
    ["a non-integer deadline", { deadline: 1.5 }],
    ["a raw transaction", { transaction: { to: TOKEN, data: "0x", value: "0" } }],
    ["another simulated output", { simulation: { ...previewed.simulation, simulatedOut: "1999" } }],
    [
      "a full simulation for a seller that is not ready",
      { readiness: { ...readiness, missing: ["permit2_allowance"], ready: false } },
    ],
    [
      "a skipped simulation for a ready seller",
      { simulation: { ...previewed.simulation, full: "skipped_not_ready" } },
    ],
    ["ready with something missing", { readiness: { ...readiness, missing: ["token_balance"] } }],
    [
      "an unknown missing step",
      { readiness: { ...readiness, missing: ["approve"], ready: false } },
    ],
    ["a control that did not reproduce", { simulation: { ...previewed.simulation, control: "x" } }],
  ])("rejects %s", (_n, over) => {
    expect(parseSellPreviewResponse({ ...previewed, ...over }, ASKED)).toBeNull();
  });

  it("accepts a sell refusal and rejects one without the sell side or a known reason", () => {
    const reasons = ["shortfall_too_high"];
    const refused = { status: "refused", token: TOKEN, side: "sell", reasons, policy };
    expect(parseSellPreviewResponse(refused, ASKED)).toEqual(refused);
    expect(parseSellPreviewResponse({ ...refused, side: undefined }, ASKED)).toBeNull();
    expect(parseSellPreviewResponse({ ...refused, reasons: ["nope"] }, ASKED)).toBeNull();
    expect(parseSellPreviewResponse({ ...refused, reasons: [] }, ASKED)).toBeNull();
  });

  it("passes unverifiable and unsupported answers through, and nothing else", () => {
    const u = { status: "unverifiable", token: TOKEN, reason: "simulation_failed" };
    expect(parseSellPreviewResponse(u, ASKED)).toEqual(u);
    expect(parseSellPreviewResponse({ ...u, reason: "made_up" }, ASKED)).toBeNull();
    const n = { status: "unsupported", token: TOKEN, reason: "dividend_tracker" };
    expect(parseSellPreviewResponse(n, ASKED)).toEqual(n);
    expect(parseSellPreviewResponse({ ...previewed, status: "simulated" }, ASKED)).toBeNull();
    expect(parseSellPreviewResponse(null, ASKED)).toBeNull();
  });

  it("has fixed text for every refusal and missing step", () => {
    for (const t of [...Object.values(SELL_REFUSED_TEXT), ...Object.values(SELL_MISSING_TEXT)]) {
      expect(t.length).toBeGreaterThan(10);
    }
  });
});
