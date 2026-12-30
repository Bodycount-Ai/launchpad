import { describe, expect, it } from "vitest";
import {
  makeExpiryAnchor,
  formatBpsAsPercent,
  isPreviewableAddress,
  msUntilExpiry,
  parseEthToWei,
  parseQuoteResponse,
  parseSlippageBps,
  REFUSED_TEXT,
  serverTimeMs,
  UNVERIFIABLE_TEXT,
} from "./quote-view";

const TOKEN = "0x" + "ab".repeat(20);
const policy = {
  maxTaxBps: 500,
  maxSurchargeBps: 0,
  maxPriceImpactBps: 1500,
  warnPriceImpactBps: 300,
  maxAmountInWei: "1000000000000000000",
};
const ASKED = { token: TOKEN, amountIn: "1000", slippageBps: 100 };
const fees = { combinedBps: 100, quoteBps: 100, burnBps: 0, surchargeBps: 0 };
// Shape-only test input (not market data): what the route's type promises.
const quoted = {
  status: "quoted",
  token: TOKEN,
  block: { number: 1, hash: "0x" + "00".repeat(32), timestamp: 1 },
  validForSeconds: 15,
  quotedAt: 1_800_000_000,
  expiresAt: 1_800_000_015,
  amountIn: "1000",
  expectedOut: "2000",
  minReceived: "1980",
  spotOut: "2100",
  slippageBps: 100,
  totalShortfallBps: 476.2,
  priceImpactBps: 380.5,
  fees,
  policy,
  warnings: ["price_impact_above_warning"],
};

describe("parseEthToWei", () => {
  it.each([
    ["1", "1000000000000000000"],
    ["0.1", "100000000000000000"],
    ["0.000000000000000001", "1"],
    ["  2.5 ", "2500000000000000000"],
    ["10", "10000000000000000000"],
  ])("%s", (text, wei) => expect(parseEthToWei(text)?.toString()).toBe(wei));
  it.each([
    "",
    "0",
    "0.0",
    "-1",
    "+1",
    "1e3",
    "1,5",
    ".5",
    "1.",
    "0x10",
    "1 000",
    "0.0000000000000000001",
    "１",
    "9".repeat(30),
    "Infinity",
    "NaN",
  ])("rejects %j", (text) => expect(parseEthToWei(text)).toBeNull());
});

describe("parseSlippageBps", () => {
  it("accepts whole numbers only", () => {
    expect(parseSlippageBps("100")).toBe(100);
    for (const bad of ["", "-1", "1.5", "1e2", "abc", "123456"]) {
      expect(parseSlippageBps(bad)).toBeNull();
    }
  });
});

describe("formatBpsAsPercent", () => {
  it("shows two decimals", () => {
    expect(formatBpsAsPercent(341.12)).toBe("3.41%");
    expect(formatBpsAsPercent(100)).toBe("1.00%");
  });
});

describe("parseQuoteResponse", () => {
  it("accepts every documented shape", () => {
    expect(parseQuoteResponse(quoted, ASKED)?.status).toBe("quoted");
    expect(
      parseQuoteResponse(
        { status: "refused", token: TOKEN, reasons: ["tax_too_high"], policy },
        ASKED,
      )?.status,
    ).toBe("refused");
    expect(
      parseQuoteResponse(
        { status: "unsupported", token: TOKEN, reason: "not_registry_launch_token" },
        ASKED,
      )?.status,
    ).toBe("unsupported");
    expect(
      parseQuoteResponse({ status: "unverifiable", token: TOKEN, reason: "busy" }, ASKED)?.status,
    ).toBe("unverifiable");
  });

  it("rejects wrong types, missing fields, unknown statuses and reasons", () => {
    const bad: unknown[] = [
      null,
      "quoted",
      [],
      {},
      { ...quoted, status: "executable" },
      { ...quoted, token: "0xABC" },
      { ...quoted, expectedOut: 2000 },
      { ...quoted, expectedOut: "-1" },
      { ...quoted, expectedOut: "1e3" },
      { ...quoted, priceImpactBps: "3" },
      { ...quoted, priceImpactBps: Number.NaN },
      { ...quoted, validForSeconds: 0 },
      { ...quoted, validForSeconds: 3600 },
      { ...quoted, fees: { ...fees, burnBps: undefined } },
      { ...quoted, policy: { ...policy, maxAmountInWei: "x" } },
      { ...quoted, warnings: ["<script>"] },
      { status: "refused", token: TOKEN, reasons: [], policy },
      { status: "refused", token: TOKEN, reasons: ["anything"], policy },
      { status: "unverifiable", token: TOKEN, reason: "<img src=x>" },
      { status: "unsupported", token: TOKEN },
    ];
    for (const b of bad) expect(parseQuoteResponse(b, ASKED)).toBeNull();
  });

  it("names the trade settings, not only quote limits, when the server settings are invalid", () => {
    // policy_misconfigured also covers invalid RPC limits, which switch off trade-support and
    // simulations as well as quotes.
    expect(UNVERIFIABLE_TEXT.policy_misconfigured).toBe(
      "The server's trade settings are invalid, so trade previews are off.",
    );
    expect(UNVERIFIABLE_TEXT.policy_misconfigured).not.toMatch(/quote limits/);
  });

  it("accepts block_reorged and shows a plain message for it", async () => {
    const { parseUnverifiableEnvelope } = await import("./quote-view");
    const body = { status: "unverifiable", token: TOKEN, reason: "block_reorged" };
    expect(parseQuoteResponse(body, ASKED)).toEqual(body);
    expect(
      parseUnverifiableEnvelope({ error: "unverifiable", reason: "block_reorged" }, TOKEN),
    ).toEqual(body);
    expect(UNVERIFIABLE_TEXT.block_reorged).toBe(
      "The chain changed while this was checked, so nothing is shown. Try again.",
    );
  });

  it("has fixed text for every reason (nothing from the response is echoed)", () => {
    for (const t of [...Object.values(REFUSED_TEXT), ...Object.values(UNVERIFIABLE_TEXT)]) {
      expect(t.length).toBeGreaterThan(10);
    }
  });
});

describe("parseUnverifiableEnvelope", () => {
  it("maps only the documented 503 body", async () => {
    const { parseUnverifiableEnvelope } = await import("./quote-view");
    expect(
      parseUnverifiableEnvelope({ error: "unverifiable", reason: "busy", retryAfter: 2 }, TOKEN),
    ).toEqual({ status: "unverifiable", token: TOKEN, reason: "busy" });
    for (const bad of [
      null,
      {},
      { error: "other", reason: "busy" },
      { error: "unverifiable", reason: "<x>" },
    ]) {
      expect(parseUnverifiableEnvelope(bad, TOKEN)).toBeNull();
    }
    expect(parseUnverifiableEnvelope({ error: "unverifiable", reason: "busy" }, "nope")).toBeNull();
  });
});

describe("response integrity (the answer must be the one that was asked for)", () => {
  const other = "0x" + "cd".repeat(20);
  it("rejects a quote for another token, amount or slippage, and accepts only the exact match", () => {
    expect(parseQuoteResponse(quoted, ASKED)).not.toBeNull();
    expect(parseQuoteResponse({ ...quoted, token: other }, ASKED)).toBeNull();
    expect(parseQuoteResponse({ ...quoted, amountIn: "1001" }, ASKED)).toBeNull();
    expect(parseQuoteResponse({ ...quoted, amountIn: "01000" }, ASKED)).toBeNull();
    expect(parseQuoteResponse({ ...quoted, slippageBps: 101 }, ASKED)).toBeNull();
    expect(parseQuoteResponse({ ...quoted, slippageBps: 100.5 }, ASKED)).toBeNull();
  });
  it("rejects every other status when it is about another token", () => {
    const others: unknown[] = [
      { status: "refused", token: other, reasons: ["tax_too_high"], policy },
      { status: "unsupported", token: other, reason: "not_registry_launch_token" },
      { status: "unverifiable", token: other, reason: "busy" },
    ];
    for (const o of others) expect(parseQuoteResponse(o, ASKED)).toBeNull();
  });
  it("requires consistent timestamps on a quote", () => {
    for (const bad of [
      { expiresAt: 1_800_000_016 }, // does not equal quotedAt + validForSeconds
      { expiresAt: 1_800_000_014 },
      { quotedAt: 1.5 },
      { expiresAt: "1800000015" },
      { quotedAt: undefined },
    ]) {
      expect(parseQuoteResponse({ ...quoted, ...bad }, ASKED)).toBeNull();
    }
  });
});

describe("address check before a request path is built", () => {
  it("accepts only 0x + 40 lower-case hex", () => {
    expect(isPreviewableAddress(TOKEN)).toBe(true);
    for (const bad of [
      "",
      "0x" + "AB".repeat(20),
      "0x" + "ab".repeat(19),
      "0x" + "ab".repeat(21),
      TOKEN + "/../health",
      TOKEN + "?x=1",
      TOKEN + "\n",
      " " + TOKEN,
      "0x" + "zz".repeat(20),
    ]) {
      expect(isPreviewableAddress(bad), bad).toBe(false);
    }
  });
});

describe("expiry arithmetic", () => {
  it("reads the server's time only from a well-formed fetchedAt that is not before the quote", () => {
    const q = 1_800_000_000;
    expect(serverTimeMs("2027-01-15T08:00:00.500Z", 1_799_999_999)).toBe(
      Date.parse("2027-01-15T08:00:00.500Z"),
    );
    for (const bad of [undefined, null, 5, "", "yesterday", "2027-01-15T08:00:00Z", "2027-01-15"]) {
      expect(serverTimeMs(bad, q)).toBeNull();
    }
    // earlier than the quote it came with (beyond the 2 s grace): not trusted
    expect(serverTimeMs(new Date((q - 10) * 1000).toISOString(), q)).toBeNull();
    expect(serverTimeMs(new Date((q - 1) * 1000).toISOString(), q)).not.toBeNull();
  });

  /**
   * A model of one request. Server clock S, device wall clock = S + skew, device monotonic clock
   * arbitrary. The request leaves at server time `sendS`, takes `up` ms to arrive, the server works
   * for `proc` ms, stamps fetchedAt, and the answer takes `down` ms back.
   */
  const run = (m: { sendS: number; up: number; proc: number; down: number; skew: number }) => {
    const perfOrigin = 123_456; // monotonic clocks start anywhere
    const sentWall = m.sendS + m.skew;
    const sentPerf = perfOrigin;
    const fetchedS = m.sendS + m.up + m.proc;
    const receiveS = fetchedS + m.down;
    const anchor = makeExpiryAnchor({
      serverFetchedMs: fetchedS,
      sentPerfMs: sentPerf,
      sentWallMs: sentWall,
      receivedPerfMs: sentPerf + (receiveS - m.sendS),
      receivedWallMs: receiveS + m.skew,
    });
    /** Time left as the browser sees it, `later` ms after receipt (both device clocks advance). */
    const shown = (expiresAtS: number, later: number) =>
      msUntilExpiry(expiresAtS, anchor, anchor.perfMs + later, anchor.wallMs + later);
    return { anchor, receiveS, shown };
  };

  it("never shows more time than the server really has left, for any delay or device clock", () => {
    const expiresAt = 1_800_000_015; // the server's own deadline, in seconds
    const sendS = (expiresAt - 15) * 1000;
    for (const skew of [0, 1, -1, 600_000, -600_000, 86_400_000, -86_400_000, 3_153_600_000_000]) {
      for (const up of [0, 50, 3_000]) {
        for (const proc of [0, 400, 2_500]) {
          for (const down of [0, 80, 1_000, 8_000, 14_000]) {
            const { receiveS, shown } = run({ sendS, up, proc, down, skew });
            const trulyLeft = expiresAt * 1000 - receiveS; // what the server really has left
            for (const later of [0, 1, 500, 5_000, 20_000]) {
              expect(
                shown(expiresAt, later),
                `skew ${skew} up ${up} proc ${proc} down ${down} later ${later}`,
              ).toBeLessThanOrEqual(trulyLeft - later);
            }
          }
        }
      }
    }
  });

  it("the old formula (offset = fetchedAt - receipt) WOULD have handed a slow answer its delay back", () => {
    // Documents the defect this replaced: with an 8 s answer leg the old estimate says ~14.5 s are
    // left when the server's own clock says 6.5 s. The new bound says 6 s.
    const expiresAt = 1_800_000_015;
    const sendS = (expiresAt - 15) * 1000;
    const { receiveS, shown } = run({ sendS, up: 0, proc: 500, down: 8_000, skew: 600_000 });
    const fetchedS = sendS + 500;
    const oldEstimate = expiresAt * 1000 - fetchedS; // offset-at-receipt: serverNow := fetchedAt
    expect(oldEstimate).toBe(14_500);
    expect(expiresAt * 1000 - receiveS).toBe(6_500);
    expect(shown(expiresAt, 0)).toBe(6_000);
  });

  it("does not depend on the device's date at all", () => {
    const expiresAt = 1_800_000_015;
    const sendS = (expiresAt - 15) * 1000;
    const base = run({ sendS, up: 0, proc: 100, down: 100, skew: 0 }).shown(expiresAt, 0);
    for (const skew of [600_000, -600_000, 86_400_000, -3_600_000]) {
      expect(run({ sendS, up: 0, proc: 100, down: 100, skew }).shown(expiresAt, 0)).toBe(base);
    }
  });

  it("a device clock set forward, or a sleep, expires the quote sooner; set backward it cannot extend it", () => {
    const expiresAt = 1_800_000_015;
    const sendS = (expiresAt - 15) * 1000;
    const { anchor } = run({ sendS, up: 0, proc: 100, down: 100, skew: 0 });
    const left = msUntilExpiry(expiresAt, anchor, anchor.perfMs, anchor.wallMs);
    // wall clock jumps 1 minute forward while the monotonic clock moved 1 s: expired
    expect(
      msUntilExpiry(expiresAt, anchor, anchor.perfMs + 1_000, anchor.wallMs + 60_000),
    ).toBeLessThan(0);
    // monotonic clock stopped during sleep, wall clock moved on: expired
    expect(msUntilExpiry(expiresAt, anchor, anchor.perfMs, anchor.wallMs + 20_000)).toBeLessThan(0);
    // wall clock set 10 minutes backward: the monotonic clock still counts
    expect(msUntilExpiry(expiresAt, anchor, anchor.perfMs + 4_000, anchor.wallMs - 600_000)).toBe(
      left - 4_000,
    );
    // neither clock may give time back
    expect(msUntilExpiry(expiresAt, anchor, anchor.perfMs - 5_000, anchor.wallMs - 5_000)).toBe(
      left,
    );
  });

  it("a negative or absurd round trip cannot extend validity", () => {
    const a = makeExpiryAnchor({
      serverFetchedMs: 1_000,
      sentPerfMs: 500,
      sentWallMs: 500,
      receivedPerfMs: 400, // clocks said time went backwards
      receivedWallMs: 300,
    });
    expect(a.serverUpperMs).toBe(1_000);
  });
});
