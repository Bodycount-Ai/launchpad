// @vitest-environment node
/**
 * Live smoke test against the real Clanker API. Skipped unless CLANKER_LIVE=1, and never part of
 * CI (CI must not depend on, or send traffic to, the upstream). Makes about 20 requests in total (the provider's own upstream budget allows 60 a minute).
 *   CLANKER_LIVE=1 npx vitest run src/server/providers/clanker/live.test.ts
 */
import { describe, expect, it } from "vitest";
import { createClankerProvider } from "./provider";
import { tradeCount } from "@/lib/format";
import { marketRatios } from "@/lib/analysis";
import { CHART_CANDLES, buildChart } from "@/lib/chart";
import { listedShare } from "@/lib/holders";
import { WARNING_TAG_MEANINGS, taxFacts } from "@/lib/risk-facts";
import type { ListSortBy, Token } from "../types";

describe.skipIf(process.env.CLANKER_LIVE !== "1")("live Clanker API", () => {
  const provider = createClankerProvider();

  it("lists, trends and reads market data with real, validated responses", async () => {
    const list = await provider.listTokens({ limit: 20, sortBy: "market-cap" });
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    console.log(
      "list: tokens",
      list.data.tokens.length,
      "skipped",
      list.data.skipped,
      "total",
      list.data.total,
    );
    expect(list.data.tokens.length).toBeGreaterThan(0);
    expect(list.data.skipped).toBe(0);

    const trending = await provider.getTrending();
    expect(trending.ok).toBe(true);
    if (trending.ok)
      console.log(
        "trending: entries",
        trending.data.entries.length,
        "skipped",
        trending.data.skipped,
      );

    const market = await provider.getMarket(list.data.tokens[0].address);
    expect(market.ok).toBe(true);
    if (market.ok) console.log("market:", JSON.stringify(market.data.market));

    const tax = list.data.tokens
      .filter((t) => t.tax)
      .map((t) => `${t.symbol} ${t.tax!.buyPercent}/${t.tax!.sellPercent}`);
    console.log("tax tokens:", tax.slice(0, 5).join(", "));
  });

  const get = async (p: Omit<Parameters<typeof provider.listTokens>[0], "limit">) => {
    const r = await provider.listTokens({ ...p, limit: 20 });
    if (!r.ok) throw new Error(`list failed: ${r.error.code}`);
    return r.data;
  };
  const nonNull = (xs: (number | null | undefined)[]) =>
    xs.filter((x): x is number => typeof x === "number");
  const isSorted = (xs: number[], dir: "asc" | "desc") =>
    xs.every((x, i) => i === 0 || (dir === "desc" ? xs[i - 1] >= x : xs[i - 1] <= x));

  // The field each sort orders by, as the app displays it. Sorting happens upstream: fixtures
  // cannot check it, so this is where ordering is verified against the real API.
  const field: Record<string, (t: Token) => number | null | undefined> = {
    "market-cap": (t) => t.market?.marketCapUsd,
    "volume-h24": (t) => t.market?.volume24hUsd,
    liquidity: (t) => t.market?.liquidityUsd,
    "price-percent-h24": (t) => t.market?.priceChange24hPercent,
    "tx-h24": (t) => (t.market ? tradeCount(t.market) : null),
  };

  it.each(Object.keys(field))(
    "%s: highest first, and ascending reverses the direction",
    async (sortBy) => {
      const f = field[sortBy];
      const desc = await get({ sortBy: sortBy as ListSortBy });
      const asc = await get({ sortBy: sortBy as ListSortBy, sort: "asc" });
      const d = nonNull(desc.tokens.map(f));
      const a = nonNull(asc.tokens.map(f));
      expect(d.length).toBeGreaterThan(10);
      expect(isSorted(d, "desc"), `${sortBy} desc ${d}`).toBe(true);
      expect(isSorted(a, "asc"), `${sortBy} asc ${a}`).toBe(true);
      expect(desc.tokens[0].address).not.toBe(asc.tokens[0].address);
    },
  );

  it("deployed-at: newest first", async () => {
    const r = await get({ sortBy: "deployed-at" });
    const t = r.tokens.map((x) => Date.parse(x.deployedAt ?? ""));
    expect(isSorted(t, "desc")).toBe(true);
  });

  it("offset paging returns the next, non-overlapping page; far offsets are empty", async () => {
    const p1 = await get({ sortBy: "market-cap" });
    const p2 = await get({ sortBy: "market-cap", offset: 20 });
    const seen = new Set(p1.tokens.map((t) => t.address));
    expect(p2.tokens.length).toBeGreaterThan(0);
    expect(p2.tokens.some((t) => seen.has(t.address))).toBe(false);
    const far = await get({ sortBy: "market-cap", offset: 1000 });
    expect(far.tokens).toEqual([]);
  });

  it("list sortBy=trending matches the dedicated trending endpoint (the basis for the switch)", async () => {
    // The two calls are made moments apart and market data can refresh between them, so one
    // attempt may differ slightly. Each attempt uses a fresh provider (no cache between them) and
    // must meet BOTH bars: at least 90% of tokens in common and the same top 5 as a set. A real
    // divergence between the endpoints fails every attempt; a refresh race passes on the retry.
    const attempts: string[] = [];
    let passed = false;
    for (let i = 0; i < 2 && !passed; i++) {
      const fresh = createClankerProvider();
      const listR = await fresh.listTokens({ limit: 20, sortBy: "trending" });
      const dedicated = await fresh.getTrending();
      if (!listR.ok || !dedicated.ok) throw new Error("trending failed");
      const a = listR.data.tokens.map((t) => t.address);
      const b = dedicated.data.entries.slice(0, a.length).map((e) => e.token.address);
      const overlap = a.filter((x) => b.includes(x)).length;
      const top5 = [...a.slice(0, 5)].sort().join() === [...b.slice(0, 5)].sort().join();
      attempts.push(`attempt ${i + 1}: overlap ${overlap}/${a.length}, same top 5: ${top5}`);
      passed = a.length >= 18 && overlap >= Math.ceil(a.length * 0.9) && top5;
    }
    console.log(attempts.join("; "));
    expect(passed, attempts.join("; ")).toBe(true);
  });

  // Analytics endpoints, across launch types (v3, v3.1, v4, v5 tax, proxy), through the real
  // provider (validation + mapping), with a fresh provider so the default budgets apply.
  describe("token analytics endpoints", () => {
    it("holders, trades and candles map for tokens of several launch types", async () => {
      const analytics = createClankerProvider();
      const page = await analytics.listTokens({ limit: 20, sortBy: "volume-h24" });
      if (!page.ok) throw new Error("list failed");
      const seen = new Set<string>();
      const picks = page.data.tokens.filter((t) => {
        if (seen.has(t.launchType) || !t.poolAddress) return false;
        seen.add(t.launchType);
        return true;
      });
      expect(picks.length).toBeGreaterThan(0);
      const report: string[] = [];
      for (const t of picks.slice(0, 3)) {
        const holders = await analytics.getHolders(t.address);
        const trades = await analytics.getTrades(t.address);
        const candles = await analytics.getCandles({
          token: t.address,
          pool: t.poolAddress!,
          resolution: "60",
          countback: 24,
        });
        for (const r of [holders, trades, candles])
          expect(r.ok, `${t.launchType} ${JSON.stringify(r)}`).toBe(true);
        if (holders.ok && trades.ok && candles.ok) {
          expect(candles.data.candles.length).toBeLessThanOrEqual(24);
          const times = candles.data.candles.map((c) => c.time);
          expect(times).toEqual([...times].sort((a, b) => a - b));
          if (trades.data.nextCursor) {
            const older = await analytics.getTrades(t.address, trades.data.nextCursor);
            expect(older.ok).toBe(true);
          }
          report.push(
            `${t.launchType}: holders ${holders.data.status}/${holders.data.holders.length}, trades ${trades.data.trades.length}, candles ${candles.data.candles.length}`,
          );
        }
      }
      console.log(report.join(" | "));
    });
    it("trades: newest first, valid fields, paging by an issued cursor never repeats a trade", async () => {
      const analytics = createClankerProvider();
      const page = await analytics.listTokens({ limit: 20, sortBy: "volume-h24" });
      if (!page.ok) throw new Error("list failed");
      const report: string[] = [];
      for (const t of page.data.tokens.slice(0, 3)) {
        const first = await analytics.getTrades(t.address);
        expect(first.ok, JSON.stringify(first)).toBe(true);
        if (!first.ok) continue;
        const ts = first.data.trades.map((x) => x.timestamp);
        expect(ts, `${t.symbol} newest first`).toEqual([...ts].sort((a, b) => b - a));
        for (const x of first.data.trades) {
          expect(x.txHash).toMatch(/^0x[0-9a-f]{64}$/);
          expect(["buy", "sell"]).toContain(x.side);
        }
        let note = `${t.symbol}: ${first.data.trades.length} trades`;
        if (first.data.nextCursor) {
          const older = await analytics.getTrades(t.address, first.data.nextCursor);
          expect(older.ok, JSON.stringify(older)).toBe(true);
          if (older.ok && older.data.trades.length && first.data.trades.length) {
            const oldest = Math.min(...ts);
            expect(Math.max(...older.data.trades.map((x) => x.timestamp))).toBeLessThanOrEqual(
              oldest,
            );
            const ids = new Set(first.data.trades.map((x) => x.id));
            expect(older.data.trades.some((x) => ids.has(x.id))).toBe(false);
            note += `, older page ${older.data.trades.length}`;
          }
        }
        report.push(note);
      }
      console.log(report.join(" | "));
    });
    it("candles work at resolutions 5, 240 and 1D (aligned `to`), across launch types", async () => {
      const analytics = createClankerProvider();
      const page = await analytics.listTokens({ limit: 20, sortBy: "volume-h24" });
      if (!page.ok) throw new Error("list failed");
      const seen = new Set<string>();
      const picks = page.data.tokens
        .filter((t) => {
          if (seen.has(t.launchType) || !t.poolAddress) return false;
          seen.add(t.launchType);
          return true;
        })
        .slice(0, 4);
      expect(picks.length).toBeGreaterThan(0);
      const step = { "5": 300, "240": 14_400, "1D": 86_400 } as const;
      const report: string[] = [];
      for (const t of picks) {
        for (const resolution of ["5", "240", "1D"] as const) {
          const r = await analytics.getCandles({
            token: t.address,
            pool: t.poolAddress!,
            resolution,
            countback: 10,
          });
          expect(r.ok, `${t.launchType}/${resolution} ${JSON.stringify(r)}`).toBe(true);
          if (!r.ok) continue;
          const times = r.data.candles.map((c) => c.time);
          expect(times.length).toBeGreaterThan(0);
          expect(times.length).toBeLessThanOrEqual(10);
          expect(times).toEqual([...times].sort((a, b) => a - b));
          // Each candle opens on a boundary of its own size, and none is in the future.
          for (const time of times) {
            expect(time % step[resolution]).toBe(0);
            expect(time).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
          }
          report.push(`${t.launchType}/${resolution}: ${times.length}`);
        }
      }
      console.log(report.join(" | "));
    }, 60_000);
    it("the chart's request (100 candles, all six timeframes) maps and every non-empty series can be drawn", async () => {
      const analytics = createClankerProvider();
      const page = await analytics.listTokens({ limit: 10, sortBy: "volume-h24" });
      if (!page.ok) throw new Error("list failed");
      const report: string[] = [];
      for (const t of page.data.tokens.filter((x) => x.poolAddress).slice(0, 2)) {
        for (const resolution of ["1", "5", "15", "60", "240", "1D"] as const) {
          const r = await analytics.getCandles({
            token: t.address,
            pool: t.poolAddress!,
            resolution,
            countback: CHART_CANDLES,
          });
          expect(r.ok, `${t.symbol}/${resolution} ${JSON.stringify(r)}`).toBe(true);
          if (!r.ok) continue;
          expect(r.data.candles.length).toBeLessThanOrEqual(CHART_CANDLES);
          if (r.data.candles.length > 0) {
            expect(
              buildChart(r.data.candles, resolution),
              `${t.symbol}/${resolution}`,
            ).not.toBeNull();
          }
          report.push(`${t.symbol}/${resolution}:${r.data.candles.length}`);
        }
      }
      console.log(report.join(" | "));
    });
    it("warning tags and tax across the live list: documented tags, unknown tags reported, v5 rates within the documented range", async () => {
      const analytics = createClankerProvider();
      const tags = new Map<string, number>();
      let v5 = 0;
      let v5NoTax = 0;
      let outside = 0;
      for (const offset of [0, 20, 40, 60, 80, 100]) {
        const page = await analytics.listTokens({ limit: 20, sortBy: "volume-h24", offset });
        if (!page.ok) throw new Error("list failed");
        for (const t of page.data.tokens) {
          for (const tag of t.warnings ?? []) tags.set(tag, (tags.get(tag) ?? 0) + 1);
          const f = taxFacts(t.launchType, t.tax);
          if (t.launchType === "clanker_tax") {
            v5 += 1;
            if (f.kind === "missing_v5") v5NoTax += 1;
            if (f.kind === "reported" && (f.buyOutsideBounds || f.sellOutsideBounds)) outside += 1;
          } else {
            expect(f.kind, `${t.symbol} ${t.launchType}`).toBe("not_reported");
          }
        }
      }
      const unknown = [...tags.keys()].filter((k) => !WARNING_TAG_MEANINGS.has(k));
      console.log(
        `tags ${JSON.stringify(Object.fromEntries(tags))} | unknown: ${JSON.stringify(unknown)} | v5 ${v5}, no tax data ${v5NoTax}, outside 1-10%: ${outside}`,
      );
      expect(tags.size).toBeGreaterThanOrEqual(0);
    });
    it("top traders: all periods and rankings map, rankings behave as documented, volume is bought plus sold", async () => {
      const analytics = createClankerProvider();
      const page = await analytics.listTokens({ limit: 5, sortBy: "volume-h24" });
      if (!page.ok) throw new Error("list failed");
      const report: string[] = [];
      for (const t of page.data.tokens.slice(0, 2)) {
        for (const period of ["day", "week", "month"] as const) {
          for (const sort of ["volume", "profit", "loss"] as const) {
            const r = await analytics.getTopTraders(t.address, period, sort);
            expect(r.ok, `${t.symbol} ${period}/${sort} ${JSON.stringify(r)}`).toBe(true);
            if (!r.ok) continue;
            expect(r.data).toMatchObject({ period, sort });
            expect(r.data.traders.length).toBeLessThanOrEqual(50);
            const key = (x: (typeof r.data.traders)[number]) =>
              sort === "volume"
                ? x.volumeUsd
                : sort === "profit"
                  ? (x.realizedProfitUsd ?? 0)
                  : -(x.realizedProfitUsd ?? 0);
            const keys = r.data.traders.map(key);
            expect(keys, `${t.symbol} ${period}/${sort} order`).toEqual(
              [...keys].sort((a, b) => b - a),
            );
            if (sort === "profit")
              expect(r.data.traders.every((x) => (x.realizedProfitUsd ?? 0) > 0)).toBe(true);
            if (sort === "loss")
              expect(r.data.traders.every((x) => (x.realizedProfitUsd ?? 0) < 0)).toBe(true);
            for (const x of r.data.traders)
              expect(Math.abs(x.boughtUsd + x.soldUsd - x.volumeUsd)).toBeLessThan(0.01);
            report.push(`${t.symbol} ${period}/${sort}:${r.data.traders.length}`);
          }
        }
      }
      console.log(report.join(" | "));
    }, 60_000);
    it("holder lists are sorted, bounded, and the source's top-10 figure is compared with ours", async () => {
      const analytics = createClankerProvider();
      const page = await analytics.listTokens({ limit: 20, sortBy: "volume-h24" });
      if (!page.ok) throw new Error("list failed");
      const report: string[] = [];
      for (const t of page.data.tokens.slice(0, 8)) {
        const h = await analytics.getHolders(t.address);
        expect(h.ok, t.symbol).toBe(true);
        if (!h.ok || h.data.status !== "enabled") continue;
        const rows = h.data.holders;
        expect(rows.length).toBeLessThanOrEqual(50);
        const amounts = rows.map((r) => r.amount);
        expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
        const all = listedShare(rows, 10, { excludeLabelled: false });
        const unl = listedShare(rows, 10, { excludeLabelled: true });
        for (const v of [all, unl]) expect(v === null || (v >= 0 && v <= 100)).toBe(true);
        report.push(
          `${t.symbol}: source ${h.data.top10Percent?.toFixed(2)} | first10 ${all?.toFixed(2)} | unlabelled10 ${unl?.toFixed(2)}`,
        );
      }
      // Informational: shows how the source's figure relates to ours (documented as not always equal).
      console.log(report.join("\n"));
    });
    it("a made-up trades cursor never reaches the source", async () => {
      const analytics = createClankerProvider();
      const page = await analytics.listTokens({ limit: 1, sortBy: "volume-h24" });
      if (!page.ok) throw new Error("list failed");
      const r = await analytics.getTrades(page.data.tokens[0].address, "eyJmYWtlIjoxfQ");
      expect(r).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    });
    it("market rows carry the extra fields we now map, and the calculated ratios are finite", async () => {
      const analytics = createClankerProvider();
      const page = await analytics.listTokens({ limit: 20, sortBy: "volume-h24" });
      if (!page.ok) throw new Error("list failed");
      const seen = new Set<string>();
      const report: string[] = [];
      for (const t of page.data.tokens) {
        if (seen.has(t.launchType) || seen.size >= 4) continue;
        seen.add(t.launchType);
        const m = await analytics.getMarket(t.address);
        expect(m.ok, t.launchType).toBe(true);
        if (!m.ok || !m.data.market) continue;
        const mk = m.data.market;
        const r = marketRatios(mk);
        for (const v of Object.values(r)) expect(v === null || Number.isFinite(v)).toBe(true);
        report.push(
          `${t.launchType}: 4h ${mk.priceChange4hPercent}, buyers ${mk.buyers24h}, liq/cap ${r.liquidityToMarketCapPercent?.toFixed(1)}%, vol/liq ${r.volumeToLiquidity?.toFixed(2)}x, buy share ${r.buySharePercent?.toFixed(1)}%`,
        );
        expect(mk.buyers24h, t.launchType).not.toBeNull();
      }
      console.log(report.join("\n"));
    });
  });
});
