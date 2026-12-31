import { describe, expect, it } from "vitest";
import {
  DEFAULT_QUOTE_POLICY,
  DEFAULT_RPC_LIMITS,
  DEFAULT_RPC_URLS,
  MIN_AMOUNT_IN_WEI,
  QUOTE_POLICY_CEILINGS,
  RPC_LIMIT_BOUNDS,
  SLIPPAGE_DEFAULT_BPS,
  SLIPPAGE_MAX_BPS,
  SLIPPAGE_MIN_BPS,
  parseQuotePolicy,
  parseRpcLimits,
  joinRpcSettings,
  parseRpcUrls,
} from "./config";
import { MAX_JOB_COST } from "./rpc-budget";

describe("parseRpcUrls", () => {
  it("uses two public endpoints on different hosts by default", () => {
    for (const v of [undefined, "", "   "]) {
      const r = parseRpcUrls(v);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.urls).toHaveLength(DEFAULT_RPC_URLS.length);
    }
    expect(new Set(DEFAULT_RPC_URLS.map((u) => new URL(u).hostname)).size).toBe(2);
  });

  it("accepts two or more https endpoints on different hosts", () => {
    const r = parseRpcUrls("https://a.example.com/key123, https://b.example.org");
    expect(r).toEqual({
      ok: true,
      urls: ["https://a.example.com/key123", "https://b.example.org/"],
    });
  });

  it.each([
    ["one endpoint", "https://a.example.com"],
    ["two entries on one host", "https://a.example.com/x,https://A.EXAMPLE.com/y"],
    [
      "one URL written twice (with and without the trailing slash)",
      "https://a.example.com,https://a.example.com/,https://b.example.org",
    ],
    [
      "one URL repeated exactly",
      "https://a.example.com/key,https://b.example.org,https://a.example.com/key",
    ],
    [
      "one URL repeated with a different host case",
      "https://a.example.com/key,https://A.Example.COM/key,https://b.example.org",
    ],
    [
      "two paths on one host beside a second host",
      "https://a.example.com/one,https://a.example.com/two,https://b.example.org",
    ],
    [
      "the same host with an explicit default port",
      "https://a.example.com,https://a.example.com:443/,https://b.example.org",
    ],
    [
      "the same host on another port",
      "https://a.example.com,https://a.example.com:8443/,https://b.example.org",
    ],
    [
      "a repeated host with a trailing dot",
      "https://a.example.com,https://a.example.com./,https://b.example.org",
    ],
    [
      "a repeated host with two trailing dots",
      "https://a.example.com,https://a.example.com../,https://b.example.org",
    ],
    [
      "a repeated host with two trailing dots, written first",
      "https://a.example.com..,https://a.example.com,https://b.example.org",
    ],
    ["http", "https://a.example.com,http://b.example.com"],
    ["credentials", "https://u:p@a.example.com,https://b.example.com"],
    ["an IPv4 literal", "https://127.0.0.1,https://b.example.com"],
    ["an IPv6 literal", "https://[::1],https://b.example.com"],
    ["localhost", "https://localhost,https://b.example.com"],
    ["a fragment", "https://a.example.com#x,https://b.example.com"],
    ["garbage", "not a url,https://b.example.com"],
    ["a file URL", "file:///etc/passwd,https://b.example.com"],
    ["a trailing empty entry", "https://a.example.com,https://b.example.com,"],
    [
      "more than four endpoints",
      "https://a.x.com,https://b.x.com,https://c.x.com,https://d.x.com,https://e.x.com",
    ],
  ])("rejects %s", (_n, value) => {
    expect(parseRpcUrls(value)).toEqual({ ok: false });
  });

  it("accepts the default endpoints written explicitly, and up to four distinct hosts", () => {
    expect(parseRpcUrls(DEFAULT_RPC_URLS.join(","))).toEqual({
      ok: true,
      urls: DEFAULT_RPC_URLS.map((u) => new URL(u).toString()),
    });
    const four =
      "https://a.example.com,https://b.example.org,https://c.example.net,https://d.x.com";
    const r = parseRpcUrls(four);
    expect(r.ok).toBe(true);
    if (r.ok) expect(new Set(r.urls.map((u) => new URL(u).hostname)).size).toBe(4);
  });

  it("accepts two subdomains of one domain: one operator cannot be detected from URLs alone", () => {
    // Documented gap (docs/SECURITY.md): telling operators apart needs a public-suffix list or
    // operator input, so these are two hosts with two budgets.
    expect(parseRpcUrls("https://one.example.com,https://two.example.com").ok).toBe(true);
  });
});

describe("parseQuotePolicy", () => {
  const ETH = BigInt("1000000000000000000");

  it("defaults to the owner-approved policy", () => {
    expect(DEFAULT_QUOTE_POLICY).toEqual({
      maxTaxBps: 500,
      maxSurchargeBps: 0,
      maxPriceImpactBps: 1500,
      warnPriceImpactBps: 300,
      maxAmountInWei: ETH,
    });
    for (const env of [{}, { TRADE_MAX_TAX_BPS: "" }, { TRADE_MAX_TAX_BPS: "  " }]) {
      expect(parseQuotePolicy(env)).toEqual({ ok: true, policy: DEFAULT_QUOTE_POLICY });
    }
  });

  it("slippage defaults and bounds are the approved ones", () => {
    expect([SLIPPAGE_DEFAULT_BPS, SLIPPAGE_MIN_BPS, SLIPPAGE_MAX_BPS]).toEqual([100, 10, 1000]);
    expect(MIN_AMOUNT_IN_WEI).toBe(BigInt("1000000000000"));
  });

  it("accepts values up to each ceiling, and tightening to zero", () => {
    expect(
      parseQuotePolicy({
        TRADE_MAX_TAX_BPS: "0",
        TRADE_MAX_SURCHARGE_BPS: String(QUOTE_POLICY_CEILINGS.maxSurchargeBps),
        TRADE_MAX_IMPACT_BPS: String(QUOTE_POLICY_CEILINGS.maxPriceImpactBps),
        TRADE_WARN_IMPACT_BPS: "100",
        TRADE_MAX_ETH_IN_WEI: String(QUOTE_POLICY_CEILINGS.maxAmountInWei),
      }),
    ).toEqual({
      ok: true,
      policy: {
        maxTaxBps: 0,
        maxSurchargeBps: 500,
        maxPriceImpactBps: 3000,
        warnPriceImpactBps: 100,
        maxAmountInWei: ETH * BigInt(10),
      },
    });
  });

  it.each([
    ["tax above its ceiling", { TRADE_MAX_TAX_BPS: "2001" }],
    ["surcharge above its ceiling", { TRADE_MAX_SURCHARGE_BPS: "501" }],
    ["impact above its ceiling", { TRADE_MAX_IMPACT_BPS: "3001" }],
    ["max amount above 10 ETH", { TRADE_MAX_ETH_IN_WEI: "10000000000000000001" }],
    ["max amount below the dust minimum", { TRADE_MAX_ETH_IN_WEI: "999999999999" }],
    [
      "a warning level above the cap",
      { TRADE_MAX_IMPACT_BPS: "200", TRADE_WARN_IMPACT_BPS: "201" },
    ],
    ["a negative number", { TRADE_MAX_TAX_BPS: "-1" }],
    ["a fraction", { TRADE_MAX_TAX_BPS: "5.5" }],
    ["scientific notation", { TRADE_MAX_ETH_IN_WEI: "1e18" }],
    ["hex", { TRADE_MAX_TAX_BPS: "0x1f4" }],
    ["a leading zero", { TRADE_MAX_TAX_BPS: "0500" }],
    ["words", { TRADE_MAX_TAX_BPS: "five" }],
    ["Infinity", { TRADE_MAX_TAX_BPS: "Infinity" }],
    ["a number that overflows a safe integer", { TRADE_MAX_TAX_BPS: "99999999999999999999999999" }],
  ])("one invalid setting invalidates the whole policy: %s", (_n, env) => {
    expect(parseQuotePolicy(env)).toEqual({ ok: false });
  });

  it("an unrelated variable is ignored", () => {
    expect(parseQuotePolicy({ TRADE_MAX_TAX_BPS_TYPO: "99999" })).toEqual({
      ok: true,
      policy: DEFAULT_QUOTE_POLICY,
    });
  });
});

describe("parseRpcLimits", () => {
  it("defaults to the documented self-imposed limits (not provider limits)", () => {
    expect(parseRpcLimits({})).toEqual({ ok: true, limits: DEFAULT_RPC_LIMITS });
    expect(DEFAULT_RPC_LIMITS).toEqual({
      requestsPerMinute: 300,
      burst: 120,
      backoffBaseMs: 2_000,
      backoffMaxMs: 60_000,
      supportMaxInFlight: 2,
    });
  });

  it("reads every setting", () => {
    expect(
      parseRpcLimits({
        TRADE_RPC_REQUESTS_PER_MINUTE: "1200",
        TRADE_RPC_BURST: " 200 ",
        TRADE_RPC_BACKOFF_BASE_MS: "10000",
        TRADE_RPC_BACKOFF_MAX_MS: "10000",
        TRADE_SUPPORT_MAX_IN_FLIGHT: "8",
      }),
    ).toEqual({
      ok: true,
      limits: {
        requestsPerMinute: 1200,
        burst: 200,
        backoffBaseMs: 10_000,
        backoffMaxMs: 10_000,
        supportMaxInFlight: 8,
      },
    });
  });

  it.each([
    ["TRADE_RPC_REQUESTS_PER_MINUTE", "0"],
    ["TRADE_RPC_REQUESTS_PER_MINUTE", "60001"],
    ["TRADE_RPC_REQUESTS_PER_MINUTE", "1e3"],
    ["TRADE_RPC_REQUESTS_PER_MINUTE", "-5"],
    ["TRADE_RPC_REQUESTS_PER_MINUTE", "unlimited"],
    ["TRADE_RPC_BURST", String(MAX_JOB_COST - 1)],
    ["TRADE_RPC_BURST", "10001"],
    ["TRADE_RPC_BACKOFF_BASE_MS", "99"],
    ["TRADE_RPC_BACKOFF_BASE_MS", "100"], // the old floor
    ["TRADE_RPC_BACKOFF_BASE_MS", "999"], // just below the 1 s floor
    ["TRADE_RPC_BACKOFF_BASE_MS", "0"],
    ["TRADE_RPC_BACKOFF_MAX_MS", "100"], // the old floor
    ["TRADE_RPC_BACKOFF_MAX_MS", "9999"], // just below the 10 s floor
    ["TRADE_RPC_BACKOFF_BASE_MS", "60001"], // above the default max
    ["TRADE_RPC_BACKOFF_MAX_MS", "1999"], // below the default base
    ["TRADE_RPC_BACKOFF_MAX_MS", "3600001"],
    ["TRADE_SUPPORT_MAX_IN_FLIGHT", "0"],
    ["TRADE_SUPPORT_MAX_IN_FLIGHT", "33"],
    ["TRADE_SUPPORT_MAX_IN_FLIGHT", "2.5"],
    ["TRADE_SUPPORT_MAX_IN_FLIGHT", "012"],
  ])("refuses %s=%s: the whole config is invalid, never a silent default", (key, value) => {
    expect(parseRpcLimits({ [key]: value })).toEqual({ ok: false });
  });

  it("backoff floors: 1 s for the start and 10 s for the cap, max still at least base", () => {
    expect(RPC_LIMIT_BOUNDS.backoffBaseMs.min).toBe(1_000);
    expect(RPC_LIMIT_BOUNDS.backoffMaxMs.min).toBe(10_000);
    expect(
      parseRpcLimits({ TRADE_RPC_BACKOFF_BASE_MS: "1000", TRADE_RPC_BACKOFF_MAX_MS: "10000" }),
    ).toEqual({
      ok: true,
      limits: { ...DEFAULT_RPC_LIMITS, backoffBaseMs: 1_000, backoffMaxMs: 10_000 },
    });
    // The lowest pair that was accepted before (100 / 100) is now refused as a whole.
    expect(
      parseRpcLimits({ TRADE_RPC_BACKOFF_BASE_MS: "100", TRADE_RPC_BACKOFF_MAX_MS: "100" }),
    ).toEqual({ ok: false });
    // Base above max is still refused, even when both are above their floors.
    expect(
      parseRpcLimits({ TRADE_RPC_BACKOFF_BASE_MS: "20000", TRADE_RPC_BACKOFF_MAX_MS: "10000" }),
    ).toEqual({ ok: false });
    // The upper bounds are unchanged.
    expect(
      parseRpcLimits({ TRADE_RPC_BACKOFF_BASE_MS: "600000", TRADE_RPC_BACKOFF_MAX_MS: "3600000" })
        .ok,
    ).toBe(true);
    // The defaults sit above the new floors.
    expect(DEFAULT_RPC_LIMITS.backoffBaseMs).toBeGreaterThanOrEqual(1_000);
    expect(DEFAULT_RPC_LIMITS.backoffMaxMs).toBeGreaterThanOrEqual(10_000);
  });

  it("accepts a burst of exactly the costliest job", () => {
    expect(parseRpcLimits({ TRADE_RPC_BURST: String(MAX_JOB_COST) }).ok).toBe(true);
  });
});

describe("joinRpcSettings", () => {
  it("adds the private endpoint after the public list, and leaves the list alone without one", () => {
    expect(joinRpcSettings("https://a.example.com", "https://b.example.org/v2/key")).toBe(
      "https://a.example.com,https://b.example.org/v2/key",
    );
    expect(joinRpcSettings("https://a.example.com", undefined)).toBe("https://a.example.com");
    expect(joinRpcSettings("https://a.example.com", "  ")).toBe("https://a.example.com");
    expect(
      parseRpcUrls(joinRpcSettings("https://a.example.com", "https://b.example.org/v2/key")),
    ).toEqual({
      ok: true,
      urls: ["https://a.example.com/", "https://b.example.org/v2/key"],
    });
  });
});
