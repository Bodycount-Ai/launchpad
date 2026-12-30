import "server-only";

import { normalizeAddress } from "@/lib/validation";
import { CLANKER_ORIGIN } from "./http";
import list from "./__fixtures__/list.json";
import trending from "./__fixtures__/trending.json";
import market from "./__fixtures__/market.json";
import marketEmpty from "./__fixtures__/market-empty.json";
import marketTe from "./__fixtures__/market-te.json";
import holdersTe from "./__fixtures__/holders-te.json";
import holdersBlue from "./__fixtures__/holders-blue.json";
import tradesTe from "./__fixtures__/trades-te.json";
import tradesTe2 from "./__fixtures__/trades-te-2.json";
import tradesBlue from "./__fixtures__/trades-blue.json";
import ohlcvTe60 from "./__fixtures__/ohlcv-te-60.json";
import ohlcvTe1d from "./__fixtures__/ohlcv-te-1D.json";
import ohlcvBlue60 from "./__fixtures__/ohlcv-blue-60.json";
import ohlcvBlue1d from "./__fixtures__/ohlcv-blue-1D.json";
import tradersTeDayVolume from "./__fixtures__/traders-te-day-volume.json";
import tradersTeDayProfit from "./__fixtures__/traders-te-day-profit.json";
import tradersTeDayLoss from "./__fixtures__/traders-te-day-loss.json";
import tradersTeWeekVolume from "./__fixtures__/traders-te-week-volume.json";
import tradersTeWeekProfit from "./__fixtures__/traders-te-week-profit.json";
import tradersTeWeekLoss from "./__fixtures__/traders-te-week-loss.json";
import tradersTeMonthVolume from "./__fixtures__/traders-te-month-volume.json";
import tradersTeMonthProfit from "./__fixtures__/traders-te-month-profit.json";
import tradersTeMonthLoss from "./__fixtures__/traders-te-month-loss.json";
import tradersBlueDayVolume from "./__fixtures__/traders-blue-day-volume.json";
import tradersBlueDayProfit from "./__fixtures__/traders-blue-day-profit.json";
import tradersBlueDayLoss from "./__fixtures__/traders-blue-day-loss.json";
import tradersBlueWeekVolume from "./__fixtures__/traders-blue-week-volume.json";
import tradersBlueWeekProfit from "./__fixtures__/traders-blue-week-profit.json";
import tradersBlueWeekLoss from "./__fixtures__/traders-blue-week-loss.json";
import tradersBlueMonthVolume from "./__fixtures__/traders-blue-month-volume.json";
import tradersBlueMonthProfit from "./__fixtures__/traders-blue-month-profit.json";
import tradersBlueMonthLoss from "./__fixtures__/traders-blue-month-loss.json";

const TE = "0xa4ccdeaeb02e574aaf89eb39bca73169327dcccc";
const BLUE = "0xa11e8702ffa9067b2655ebaa695593ee9ff0cccc";
const OHLCV_TE = { "60": ohlcvTe60, "1D": ohlcvTe1d };
const OHLCV_BLUE = { "60": ohlcvBlue60, "1D": ohlcvBlue1d };

/** Recorded top-traders answers, keyed "period|sort". */
const TRADERS_TE: Record<string, unknown> = {
  "day|volume": tradersTeDayVolume,
  "day|profit": tradersTeDayProfit,
  "day|loss": tradersTeDayLoss,
  "week|volume": tradersTeWeekVolume,
  "week|profit": tradersTeWeekProfit,
  "week|loss": tradersTeWeekLoss,
  "month|volume": tradersTeMonthVolume,
  "month|profit": tradersTeMonthProfit,
  "month|loss": tradersTeMonthLoss,
};
const TRADERS_BLUE: Record<string, unknown> = {
  "day|volume": tradersBlueDayVolume,
  "day|profit": tradersBlueDayProfit,
  "day|loss": tradersBlueDayLoss,
  "week|volume": tradersBlueWeekVolume,
  "week|profit": tradersBlueWeekProfit,
  "week|loss": tradersBlueWeekLoss,
  "month|volume": tradersBlueMonthVolume,
  "month|profit": tradersBlueMonthProfit,
  "month|loss": tradersBlueMonthLoss,
};

/**
 * A `fetch` replacement that answers the three Clanker endpoints from the real recorded responses
 * in `__fixtures__/`. It is plugged in underneath the real HTTP client, so the real URL building,
 * size cap, validation and mapping all still run. Nothing here is invented: the bodies are the
 * recorded ones; the only logic is choosing which recorded body to return.
 *
 *  - /api/tokens           the recorded list (filtered to an exact address when `q` is an address;
 *                          `offset` slices it; the sort is NOT simulated)
 *  - /api/tokens/trending  the recorded trending response
 *  - /api/tokens/<addr>/market
 *      the recorded market for fixture tokens (the last fixture token gets the recorded
 *      "no market data" response, and TE the recorded market with real trading figures), 404 for
 *      any other address.
 *  - /api/tokens/<addr>/top-traders
 *      recorded for TE and BLUE in all nine period and sort combinations (BLUE's are all empty
 *      lists, as recorded); an invalid period or sort gets 400 like the source, any other token
 *      404. Not simulated: the CDN caching.
 *  - /api/tokens/<addr>/holders, /trades and /api/tokens/ohlcv
 *      recorded for two tokens only: TE (a tax token with data) and BLUE (the edge case: holders
 *      "disabled", no trades, one candle). Every other token gets 404, like an unknown token.
 *      The recorded lists are trimmed (8 holders, 8 trades per page, 30 candles); the trades
 *      cursor of page 1 serves page 2 (whose cursor is set to null), any other cursor gets 502
 *      like the real source. Candles are recorded for resolutions 60 and 1D only (other
 *      resolutions get 404); the pool and time range are not simulated.
 */
export function createFixtureFetch(): typeof fetch {
  const tokens = list.data as { contract_address: string }[];
  const emptyMarketAddress = normalizeAddress(tokens[tokens.length - 1]?.contract_address);
  const known = new Set(tokens.map((t) => normalizeAddress(t.contract_address)));

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  return async (input) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.origin !== CLANKER_ORIGIN) return json({ error: "fixture mode: unexpected host" }, 500);

    if (url.pathname === "/api/tokens/trending") return json(trending);
    // No creator search was recorded: every wallet has no listed tokens in fixture mode.
    if (url.pathname === "/api/search-creator") {
      if (!normalizeAddress(url.searchParams.get("q"))) return json({ error: "Invalid q" }, 400);
      return json({ tokens: [], users: [], total: 0, hasMore: false });
    }
    if (url.pathname === "/api/tokens/ohlcv") {
      const token = normalizeAddress(url.searchParams.get("token"));
      const res = url.searchParams.get("resolution");
      const set = token === TE ? OHLCV_TE : token === BLUE ? OHLCV_BLUE : undefined;
      const body = set && res ? (set as Record<string, unknown>)[res] : undefined;
      return body ? json(body) : json({ error: "Token not found" }, 404);
    }
    const tt = /^\/api\/tokens\/(0x[0-9a-fA-F]{40})\/top-traders$/.exec(url.pathname);
    if (tt) {
      const address = normalizeAddress(tt[1]);
      const period = url.searchParams.get("period") ?? "day";
      const sort = url.searchParams.get("sort") ?? "volume";
      if (!["day", "week", "month"].includes(period)) return json({ error: "Invalid period" }, 400);
      if (!["volume", "profit", "loss"].includes(sort)) return json({ error: "Invalid sort" }, 400);
      if (address !== TE && address !== BLUE) return json({ error: "Token not found" }, 404);
      return json((address === TE ? TRADERS_TE : TRADERS_BLUE)[`${period}|${sort}`]);
    }
    const sub = /^\/api\/tokens\/(0x[0-9a-fA-F]{40})\/(holders|trades)$/.exec(url.pathname);
    if (sub) {
      const address = normalizeAddress(sub[1]);
      if (address !== TE && address !== BLUE) return json({ error: "Token not found" }, 404);
      if (sub[2] === "holders") return json(address === TE ? holdersTe : holdersBlue);
      if (address === BLUE) return json(tradesBlue);
      const cursor = url.searchParams.get("cursor");
      if (!cursor) return json(tradesTe);
      return cursor === tradesTe.cursor ? json(tradesTe2) : json({ error: "unavailable" }, 502);
    }
    if (url.pathname === "/api/tokens") {
      const q = normalizeAddress(url.searchParams.get("q"));
      if (!q) {
        // Paging only slices the recorded rows; sorting is not simulated (the recorded order is
        // always returned), so tests of ordering belong to the opt-in live test. Past the last
        // recorded row the answer is empty with no next cursor, like the real source.
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? tokens.length);
        if (!offset) return json({ ...list, data: tokens.slice(0, limit) });
        const rest = tokens.slice(offset, offset + limit);
        return json({ ...list, data: rest, cursor: undefined });
      }
      return json({
        ...list,
        data: tokens.filter((t) => normalizeAddress(t.contract_address) === q),
      });
    }
    const m = /^\/api\/tokens\/(0x[0-9a-fA-F]{40})\/market$/.exec(url.pathname);
    if (m) {
      const address = normalizeAddress(m[1]);
      if (!known.has(address)) return json({ error: "not found" }, 404);
      return json(
        address === emptyMarketAddress ? marketEmpty : address === TE ? marketTe : market,
      );
    }
    return json({ error: "not found" }, 404);
  };
}
