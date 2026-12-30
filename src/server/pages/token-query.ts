import "server-only";

import { DEFAULT_TIMEFRAME } from "@/lib/chart";
import { parseEnum } from "@/lib/validation";
import {
  CANDLE_RESOLUTIONS,
  TRADER_PERIODS,
  TRADER_SORTS,
  type CandleResolution,
  type TraderPeriod,
  type TraderSort,
} from "@/server/providers/types";

/**
 * Tabs of the token page that are BUILT. A tab is added here in the stage that builds it, so a
 * URL can never name a tab that renders nothing. `overview` is the default and is left out of
 * generated links.
 */
export const TOKEN_TABS = ["overview", "holders", "trades", "chart", "traders"] as const;
export type TokenTab = (typeof TOKEN_TABS)[number];
export const DEFAULT_TOKEN_TAB: TokenTab = "overview";

export interface TokenQuery {
  tab: TokenTab;
  /**
   * Opaque "older trades" cursor, only with `tab=trades`. Format-checked here; the provider
   * additionally sends it upstream only if this process issued it (an unknown one is refused
   * before any upstream call).
   */
  cursor?: string;
  /** Chart timeframe, only with `tab=chart` (always set there; the default is 1h). */
  tf?: CandleResolution;
  /** Top traders period and ranking, only with `tab=traders` (always set there). */
  period?: TraderPeriod;
  sort?: TraderSort;
}

export const DEFAULT_TRADER_PERIOD: TraderPeriod = "day";
export const DEFAULT_TRADER_SORT: TraderSort = "volume";

/** Same shape the provider accepts: URL-safe base64-ish text, at most 2048 characters. */
export const TRADES_CURSOR = /^[A-Za-z0-9_\-+/=.]{1,2048}$/;

type SearchParams = Record<string, string | string[] | undefined>;
const ALLOWED = ["tab", "cursor", "tf", "period", "sort"];

/**
 * Strictly parse the token page's query string: unknown or repeated parameters are rejected, and
 * an empty `tab` counts as absent. Every accepted value has exactly one spelling.
 */
export function parseTokenQuery(
  sp: SearchParams,
  tabs: readonly string[] = TOKEN_TABS,
): { ok: true; value: TokenQuery } | { ok: false } {
  for (const [key, v] of Object.entries(sp)) {
    if (!ALLOWED.includes(key) || typeof v !== "string") return { ok: false };
  }
  // The loop above guarantees every present value is a single string.
  const rawTab = sp.tab as string | undefined;
  const cursor = sp.cursor as string | undefined;
  const rawTf = sp.tf as string | undefined;
  const rawPeriod = sp.period as string | undefined;
  const rawSort = sp.sort as string | undefined;
  const tab = rawTab ? parseEnum(rawTab, tabs) : DEFAULT_TOKEN_TAB;
  if (!tab) return { ok: false };
  if (rawTf !== undefined && tab !== "chart") return { ok: false };
  if ((rawPeriod !== undefined || rawSort !== undefined) && tab !== "traders") return { ok: false };
  if (tab === "chart") {
    // Exact allowlist match: "1d", "60 " or "01" are not timeframes.
    const tf = rawTf === undefined ? DEFAULT_TIMEFRAME : parseEnum(rawTf, CANDLE_RESOLUTIONS);
    if (cursor !== undefined || !tf) return { ok: false };
    return { ok: true, value: { tab: "chart", tf: tf as CandleResolution } };
  }
  if (tab === "traders") {
    // Exact allowlist matches again: "Day", "7d" or "" are not periods.
    const period =
      rawPeriod === undefined ? DEFAULT_TRADER_PERIOD : parseEnum(rawPeriod, TRADER_PERIODS);
    const sort = rawSort === undefined ? DEFAULT_TRADER_SORT : parseEnum(rawSort, TRADER_SORTS);
    if (cursor !== undefined || !period || !sort) return { ok: false };
    return { ok: true, value: { tab: "traders", period, sort } };
  }
  if (cursor !== undefined) {
    // A cursor means something only on the trades tab; an empty one is not "absent".
    if (tab !== "trades" || !TRADES_CURSOR.test(cursor)) return { ok: false };
    return { ok: true, value: { tab: tab as TokenTab, cursor } };
  }
  return { ok: true, value: { tab: tab as TokenTab } };
}

/**
 * Strictly parse the CSWAP page's (/token) query string: only `tf`, the chart timeframe, exactly as
 * the token page spells it. Anything else, or a repeated parameter, is rejected.
 */
export function parseCswapQuery(
  sp: SearchParams,
): { ok: true; value: { tf: CandleResolution } } | { ok: false } {
  for (const [key, v] of Object.entries(sp)) {
    if (key !== "tf" || typeof v !== "string") return { ok: false };
  }
  const rawTf = sp.tf as string | undefined;
  const tf = rawTf === undefined ? DEFAULT_TIMEFRAME : parseEnum(rawTf, CANDLE_RESOLUTIONS);
  if (!tf) return { ok: false };
  return { ok: true, value: { tf: tf as CandleResolution } };
}

/** Link to a token page tab; the default tab has no parameter. */
export function tokenHref(address: string, tab: string = DEFAULT_TOKEN_TAB): string {
  return tab === DEFAULT_TOKEN_TAB ? `/token/${address}` : `/token/${address}?tab=${tab}`;
}

/** Link to a page of the trades tab: no cursor is the newest page. */
export function tradesHref(address: string, cursor?: string): string {
  return cursor
    ? `/token/${address}?tab=trades&cursor=${encodeURIComponent(cursor)}`
    : tokenHref(address, "trades");
}

/** Link to the chart tab; the default timeframe has no parameter. */
export function chartHref(address: string, tf: CandleResolution = DEFAULT_TIMEFRAME): string {
  return tf === DEFAULT_TIMEFRAME
    ? tokenHref(address, "chart")
    : `${tokenHref(address, "chart")}&tf=${tf}`;
}

/** Link to the top traders tab; the default period and ranking have no parameters. */
export function tradersHref(
  address: string,
  period: TraderPeriod = DEFAULT_TRADER_PERIOD,
  sort: TraderSort = DEFAULT_TRADER_SORT,
): string {
  const params = [
    ...(period === DEFAULT_TRADER_PERIOD ? [] : [`period=${period}`]),
    ...(sort === DEFAULT_TRADER_SORT ? [] : [`sort=${sort}`]),
  ];
  return [tokenHref(address, "traders"), ...params].join("&");
}
