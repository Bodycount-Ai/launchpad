import { describe, expect, it, vi } from "vitest";
import list from "./__fixtures__/list.json";
import trending from "./__fixtures__/trending.json";
import market from "./__fixtures__/market.json";
import marketEmpty from "./__fixtures__/market-empty.json";
import {
  mapList,
  mapMarketResponse,
  mapToken,
  mapTrending,
  mapWarnings,
  taxRateToPercent,
} from "./map";
import { afterEach } from "vitest";

afterEach(() => vi.restoreAllMocks());

// The files in __fixtures__ are REAL responses from the Clanker API (2026-12-15), trimmed
// (long arrays cut, descriptions shortened). Tests marked SYNTHETIC build hostile input by hand.

const byType = (type: string) => list.data.find((t) => t.type === type)!;

describe("taxRateToPercent (scale 1e8 = 100%)", () => {
  it.each([
    [1_000_000, 1],
    [2_000_000, 2],
    [10_000_000, 10],
    [1_500_000, 1.5],
    [0, 0],
    [100_000_000, 100],
  ])("%d -> %d%%", (rate, pct) => expect(taxRateToPercent(rate)).toBe(pct));
  it.each([-1, 100_000_001, 1.5, NaN, Infinity])("rejects %s", (rate) =>
    expect(taxRateToPercent(rate)).toBeNull(),
  );
});

describe("real list fixture", () => {
  const result = mapList(list);
  it("maps every fixture token", () => {
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.tokens).toHaveLength(list.data.length);
    expect(result.data.skipped).toBe(0);
    expect(result.data.nextCursor).toBe("opaque-cursor-placeholder");
    expect(result.data.total).toBe(721063);
  });

  it("converts v5 tax rates, including different buy and sell rates", () => {
    if (!result.ok) throw new Error("mapping failed");
    const blue = result.data.tokens.find((t) => t.symbol === "BLUE")!;
    expect(blue.launchType).toBe("clanker_tax");
    expect(blue.tax).toEqual({ buyPercent: 3, sellPercent: 4 });
    const te = result.data.tokens.find((t) => t.symbol === "TE")!;
    expect(te.tax).toEqual({ buyPercent: 2, sellPercent: 2 });
  });

  it("reports tax as null (not zero) for every non-v5 launch type", () => {
    if (!result.ok) throw new Error("mapping failed");
    const others = result.data.tokens.filter((t) => t.launchType !== "clanker_tax");
    expect(others.length).toBeGreaterThanOrEqual(4);
    for (const t of others) expect(t.tax).toBeNull();
  });

  it("keeps warning tags, and an empty list stays empty (not null)", () => {
    if (!result.ok) throw new Error("mapping failed");
    expect(result.data.tokens.find((t) => t.symbol === "NBR")!.warnings).toEqual([
      "UNUSUAL_POSITIONS",
    ]);
    expect(result.data.tokens.find((t) => t.symbol === "BLUE")!.warnings).toEqual([]);
  });

  it("maps market numbers and lower-cases addresses", () => {
    if (!result.ok) throw new Error("mapping failed");
    for (const t of result.data.tokens) expect(t.address).toBe(t.address.toLowerCase());
    const eat = result.data.tokens.find((t) => t.symbol === "EAT")!;
    expect(eat.market?.marketCapUsd).toBe(
      list.data.find((t) => t.symbol === "EAT")!.related.market.marketCap,
    );
    expect(typeof eat.market?.liquidityUsd).toBe("number");
  });

  it("maps each token's img_url to a logo on a reviewed host, never inventing one", () => {
    if (!result.ok) throw new Error("mapping failed");
    for (const t of result.data.tokens) {
      const raw = list.data.find((r) => r.contract_address.toLowerCase() === t.address)!;
      if (
        typeof raw.img_url === "string" &&
        raw.img_url.startsWith("https://clankerworld.mypinata.cloud/ipfs/")
      ) {
        expect(t.imageUrl).toBe(raw.img_url);
      }
      if (!raw.img_url) expect(t.imageUrl).toBeNull();
    }
    expect(result.data.tokens.find((t) => t.symbol === "BLUE")!.imageUrl).toBe(
      "https://clankerworld.mypinata.cloud/ipfs/bafkreib3deh2tbw44khkxizojdqzz33sjgvdwue4fcgbblbc7tpnflaghm",
    );
  });

  it("drops a bad img_url without dropping the token (SYNTHETIC input)", () => {
    const base = list.data[0];
    for (const img_url of [42, "javascript:alert(1)", "https://evil.example.com/a.png", null]) {
      const t = mapToken({ ...base, img_url });
      expect(t).not.toBeNull();
      expect(t!.imageUrl).toBeNull();
    }
    const { img_url: _drop, ...noImage } = base;
    void _drop;
    expect(mapToken(noImage)!.imageUrl).toBeNull();
  });

  it("does not expose raw upstream fields", () => {
    if (!result.ok) throw new Error("mapping failed");
    const keys = Object.keys(result.data.tokens[0]).sort();
    expect(keys).toEqual(
      [
        "address",
        "chainId",
        "deployedAt",
        "imageUrl",
        "poolAddress",
        "launchType",
        "market",
        "name",
        "pair",
        "symbol",
        "tax",
        "warnings",
      ].sort(),
    );
  });
});

describe("real trending fixture", () => {
  it("keeps the source's ranking and attaches tokens by pool address", () => {
    const r = mapTrending(trending);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.entries.map((e) => e.rank)).toEqual([1, 2]);
    expect(r.data.skipped).toBe(0);
    for (const e of r.data.entries) expect(e.token.market).not.toBeNull();
  });
  it("counts a pool whose token is missing as skipped instead of inventing one", () => {
    const [first] = Object.keys(trending.tokens);
    const partial = {
      ...trending,
      tokens: { [first]: (trending.tokens as Record<string, unknown>)[first] },
    };
    const r = mapTrending(partial);
    expect(r.ok && r.data.entries).toHaveLength(1);
    expect(r.ok && r.data.skipped).toBe(1);
  });
});

describe("real market fixtures", () => {
  it("maps a market row; holders null stays null", () => {
    const r = mapMarketResponse(market);
    expect(r.ok && r.data.market?.marketCapUsd).toBe(market.market.marketCap);
    expect(r.ok && r.data.market?.holders).toBeNull();
    expect(r.ok && r.data.market?.updatedAt).toBe("2026-12-15T09:02:27.002Z");
  });
  it("maps the documented 'no recent market data' response to market: null", () => {
    const r = mapMarketResponse(marketEmpty);
    expect(r).toEqual({ ok: true, data: { market: null } });
  });
  it("takes holders from the market endpoint when present", () => {
    const r = mapMarketResponse({ ...market, holders: 1834 });
    expect(r.ok && r.data.market?.holders).toBe(1834);
  });
});

describe("validation failures (SYNTHETIC input)", () => {
  const good = list.data[0];
  const bad = (patch: Record<string, unknown>) => mapToken({ ...good, ...patch });

  it("accepts the unmodified token", () => expect(bad({})).not.toBeNull());
  it.each([
    ["bad address", { contract_address: "0x123" }],
    ["address not a string", { contract_address: 5 }],
    ["wrong chain", { chain_id: 1 }],
    ["chain as string", { chain_id: "8453" }],
    ["missing name", { name: undefined }],
    ["name not a string", { name: { a: 1 } }],
    ["huge name", { name: "a".repeat(10_000) }],
    ["name only invisible characters", { name: "​‮" }],
    ["warnings not an array", { warnings: "UNUSUAL_TICK" }],
    ["too many warnings", { warnings: Array.from({ length: 100 }, () => "X") }],
  ])("drops a token with %s", (_n, patch) => expect(bad(patch)).toBeNull());

  it("treats a missing warnings field as unknown (null), not as 'no warnings'", () => {
    expect(bad({ warnings: undefined })?.warnings).toBeNull();
  });
  it("gives no tax for a v5 token whose rates are missing, out of range or not integers", () => {
    const taxed = (fees: unknown) =>
      bad({
        extensions: { tax: { fees } },
      }) // good[0] is a clanker_tax token
      ?.tax;
    expect(taxed({ type: "tax" })).toBeNull();
    expect(taxed({ type: "tax", buyTaxRate: 2e6 })).toBeNull();
    expect(taxed({ type: "tax", buyTaxRate: -1, sellTaxRate: 1e6 })).toBeNull();
    expect(taxed({ type: "tax", buyTaxRate: 5e8, sellTaxRate: 1e6 })).toBeNull();
    expect(taxed({ type: "other", buyTaxRate: 1e6, sellTaxRate: 1e6 })).toBeNull();
    expect(taxed({ type: "tax", buyTaxRate: 1e6, sellTaxRate: 3e6 })).toEqual({
      buyPercent: 1,
      sellPercent: 3,
    });
  });
  it("does not trust tax data on a non-v5 token", () => {
    const v4 = byType("clanker_v4");
    const t = mapToken({
      ...v4,
      extensions: { tax: { fees: { type: "tax", buyTaxRate: 1e6, sellTaxRate: 1e6 } } },
    });
    expect(t?.tax).toBeNull();
  });
  it("does not allow a negative or non-numeric market value through", () => {
    // A malformed market section makes market unavailable; the token itself is kept.
    for (const market of [{ marketCap: -5 }, { marketCap: "12" }, "x", 5, []]) {
      const t = bad({ related: { market } });
      expect(t).not.toBeNull();
      expect(t?.market).toBeNull();
    }
  });
});

describe("hostile text (SYNTHETIC input)", () => {
  const good = list.data[0];
  it("strips bidi, zero-width and control characters from names and warning tags", () => {
    const t = mapToken({
      ...good,
      name: "Evil‮Name​\u0007",
      symbol: "A⁦B",
      warnings: ["UNUSUAL‍_TICK"],
    });
    expect(t?.name).toBe("EvilName");
    expect(t?.symbol).toBe("AB");
    expect(t?.warnings).toEqual(["UNUSUAL_TICK"]);
  });
  it("leaves markup as inert text (React escapes it; we never inject HTML)", () => {
    const t = mapToken({ ...good, name: "<img src=x onerror=alert(1)>" });
    expect(t?.name).toBe("<img src=x onerror=alert(1)>");
  });
  it("keeps unknown warning tags rather than discarding them", () => {
    expect(mapToken({ ...good, warnings: ["SOME_NEW_TAG"] })?.warnings).toEqual(["SOME_NEW_TAG"]);
  });
  it("a warning tag that is empty after sanitising makes the whole field unavailable, never a shorter list", () => {
    expect(mapToken({ ...good, warnings: ["UNUSUAL_TICK", "​‮"] })?.warnings).toBeNull();
    expect(mapToken({ ...good, warnings: ["​"] })?.warnings).toBeNull();
    expect(mapToken({ ...good, warnings: [] })?.warnings).toEqual([]);
  });
  it("mapWarnings: null stays null, an empty list stays empty, order and duplicates are kept as sent", () => {
    expect(mapWarnings(null)).toBeNull();
    expect(mapWarnings(undefined)).toBeNull();
    expect(mapWarnings([])).toEqual([]);
    expect(mapWarnings(["B", "A", "B"])).toEqual(["B", "A", "B"]);
  });
  it("rejects non-object envelopes", () => {
    for (const bad of [null, "x", 5, [], { data: "x" }, { data: [1], total: "a" }]) {
      expect(mapList(bad).ok).toBe(false);
    }
  });
  it("drops invalid items in a list and counts them", () => {
    const r = mapList({ data: [good, { nope: true }, null, 5] });
    expect(r.ok && r.data.tokens).toHaveLength(1);
    expect(r.ok && r.data.skipped).toBe(3);
  });
  it("rejects an oversized list", () => {
    expect(mapList({ data: Array.from({ length: 101 }, () => good) }).ok).toBe(false);
  });
});

describe("regression H1: schema drift must not look like an empty list", () => {
  const good = list.data[0];

  it("fails a list when items were sent but every one is invalid", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // e.g. upstream changes `warnings` from strings to objects: every token stops validating
    const drifted = list.data.map((t) => ({ ...t, warnings: [{ tag: "UNUSUAL_TICK" }] }));
    expect(mapList({ data: drifted, total: 5, cursor: null })).toEqual({ ok: false });
  });
  it("fails trending when no pool resolves to a valid token", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(mapTrending({ ...trending, tokens: {} })).toEqual({ ok: false });
  });
  it("still accepts a genuinely empty page (no items sent)", () => {
    expect(mapList({ data: [], total: 0, cursor: null })).toMatchObject({
      ok: true,
      data: { tokens: [], skipped: 0 },
    });
    expect(mapTrending({ trending: [], tokens: {} })).toMatchObject({
      ok: true,
      data: { entries: [], skipped: 0 },
    });
  });
  it("logs how many items were skipped, counts only, never upstream content", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mapList({ data: [good, { name: "SECRET-UPSTREAM-TEXT" }, null], total: 3 });
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain("skipped 2 of 3");
    expect(message).not.toContain("SECRET-UPSTREAM-TEXT");
  });
  it("does not log when nothing was skipped", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mapList(list);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("regression M1: launch-time placeholder market data is never shown as real", () => {
  it("real fixture: the tokens flagged isLaunchMarket get no market at all", () => {
    const flagged = list.data.filter(
      (t) => (t.related.market as { isLaunchMarket?: boolean }).isLaunchMarket,
    );
    expect(flagged.length).toBeGreaterThan(0); // the fixture really contains a flagged token
    const r = mapList(list);
    if (!r.ok) throw new Error("mapping failed");
    for (const f of flagged) {
      const t = r.data.tokens.find((x) => x.address === f.contract_address.toLowerCase())!;
      expect(t.market).toBeNull();
    }
    expect(r.data.tokens.find((t) => t.symbol === "EAT")!.market).not.toBeNull();
  });
  it("keeps the token, its warnings and its tax fields when only the market is dropped", () => {
    const flagged = list.data.find((t) => t.symbol === "NBR")!;
    const t = mapToken(flagged)!;
    expect(t.market).toBeNull();
    expect(t.warnings).toEqual(["UNUSUAL_POSITIONS"]);
  });
  it("treats isLaunchMarket: false (or absent) as ordinary data", () => {
    const base = list.data.find((t) => t.symbol === "EAT")!;
    for (const flag of [false, undefined]) {
      const t = mapToken({
        ...base,
        related: { market: { ...base.related.market, isLaunchMarket: flag } },
      });
      expect(t?.market?.marketCapUsd).toBe(base.related.market.marketCap);
    }
  });
  it("applies on the /market endpoint too", () => {
    const r = mapMarketResponse({
      market: { ...market.market, isLaunchMarket: true },
      holders: 12,
    });
    expect(r).toEqual({ ok: true, data: { market: null } });
  });
});
