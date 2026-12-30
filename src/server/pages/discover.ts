import "server-only";

import { normalizeAddress, parseBoundedInt, parseEnum, parseSearchQuery } from "@/lib/validation";
import { getTokenProvider } from "@/server/providers";
import { MAX_OFFSET, type ProviderResult, type Token } from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * Sorts the Discover page offers. Each is a `sortBy` the source documents
 * (docs.clanker.world/api-reference/public/tokens.md); `trending` is the source's own ranking.
 */
export const SORTS = [
  "trending",
  "deployed-at",
  "market-cap",
  "volume-h24",
  "price-percent-h24",
  "liquidity",
  "tx-h24",
] as const;
export type DiscoverSort = (typeof SORTS)[number];
export const DIRECTIONS = ["desc", "asc"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const TYPES = ["all", "standard", "tax"] as const;
export type TokenType = (typeof TYPES)[number];

export const SORT_LABELS: Record<DiscoverSort, string> = {
  trending: "Trending",
  "deployed-at": "New",
  "market-cap": "Top",
  "volume-h24": "Volume",
  "price-percent-h24": "Movers",
  liquidity: "Liquidity",
  "tx-h24": "Active",
};

/** What each sort ranks by, for screen readers and tooltips (the labels above are short). */
export const SORT_TITLES: Record<DiscoverSort, string> = {
  trending: "The source's trending ranking",
  "deployed-at": "Newest launches",
  "market-cap": "Market cap",
  "volume-h24": "24h volume",
  "price-percent-h24": "24h price change",
  liquidity: "Liquidity",
  "tx-h24": "24h trades",
};

export const TYPE_LABELS: Record<TokenType, string> = {
  all: "All",
  tax: "Tax tokens (v5)",
  standard: "Other types",
};

/**
 * What each sort leaves out, from the source's docs. Shown with the list so a missing token is not
 * mistaken for a missing launch.
 */
export const SORT_NOTES: Record<DiscoverSort, string> = {
  trending: "Trending includes only tokens that meet the source's activity thresholds.",
  "deployed-at":
    "New leaves out tokens from bulk-launch wallets until they have $100 of 24h volume (a source rule).",
  "market-cap": "Ranked by market cap: only tokens with recent market data are included.",
  "volume-h24": "Ranked by 24h volume: only tokens with recent market data are included.",
  "price-percent-h24": "Ranked by 24h change: only tokens with recent market data are included.",
  liquidity: "Ranked by liquidity: only tokens with recent market data are included.",
  "tx-h24": "Ranked by 24h trades: only tokens with recent market data are included.",
};

export const PAGE_SIZE = 20;
export { MAX_OFFSET };

export interface DiscoverQuery {
  sortBy: DiscoverSort;
  sort: Direction;
  q?: string;
  type: TokenType;
  /** Rows skipped: always a multiple of PAGE_SIZE, 0 to MAX_OFFSET. */
  offset: number;
}

export const DEFAULT_QUERY: DiscoverQuery = {
  sortBy: "trending",
  sort: "desc",
  type: "all",
  offset: 0,
};

export interface DiscoverPage {
  rows: { token: Token; rank?: number }[];
  /** True when the source says there are more rows and we are allowed to ask for them. */
  hasNext: boolean;
  /** True when the source has more rows but paging stops at MAX_OFFSET. */
  capped: boolean;
  /** The source's ESTIMATED total for this list, if reported. */
  total: number | null;
  skipped: number;
}

type SearchParams = Record<string, string | string[] | undefined>;
const ALLOWED = ["sortBy", "sort", "q", "type", "offset"];

/**
 * Strictly parse the page's query string: unknown or repeated parameters are rejected (the old
 * `view` and `cursor` parameters are unknown now). An empty value (an untouched form field) counts
 * as absent. Every accepted value has exactly one spelling, so cache keys cannot be multiplied by
 * equivalent URLs: offsets are canonical numbers in steps of PAGE_SIZE, and trending only goes
 * highest first.
 */
export function parseDiscoverQuery(
  sp: SearchParams,
): { ok: true; value: DiscoverQuery } | { ok: false } {
  for (const [key, v] of Object.entries(sp)) {
    if (!ALLOWED.includes(key) || typeof v !== "string") return { ok: false };
  }
  const value: DiscoverQuery = { ...DEFAULT_QUERY };
  if (sp.sortBy) {
    const v = parseEnum(sp.sortBy as string, SORTS);
    if (!v) return { ok: false };
    value.sortBy = v;
  }
  if (sp.sort) {
    const v = parseEnum(sp.sort as string, DIRECTIONS);
    if (!v) return { ok: false };
    value.sort = v;
  }
  if (value.sortBy === "trending" && value.sort !== "desc") return { ok: false };
  if (sp.type) {
    const v = parseEnum(sp.type as string, TYPES);
    if (!v) return { ok: false };
    value.type = v;
  }
  if (sp.q) {
    const q = parseSearchQuery(sp.q as string);
    if (!q || q.length < 2) return { ok: false };
    value.q = q;
  }
  if (sp.offset) {
    const n = parseBoundedInt(sp.offset as string, 0, MAX_OFFSET);
    if (n === null || n % PAGE_SIZE !== 0) return { ok: false };
    value.offset = n;
  }
  return { ok: true, value };
}

/** Query string for a link to another state of the discover page. Defaults are omitted. */
export function discoverHref(q: Partial<DiscoverQuery>): string {
  const params = new URLSearchParams();
  if (q.sortBy && q.sortBy !== DEFAULT_QUERY.sortBy) params.set("sortBy", q.sortBy);
  if (q.sort && q.sort !== DEFAULT_QUERY.sort && q.sortBy !== "trending")
    params.set("sort", q.sort);
  if (q.type && q.type !== DEFAULT_QUERY.type) params.set("type", q.type);
  if (q.q) params.set("q", q.q);
  if (q.offset) params.set("offset", String(q.offset));
  const s = params.toString();
  return s ? `/?${s}` : "/";
}

/**
 * Where a sort link goes: the same sort flips direction (trending cannot flip: it is always
 * highest first); a different sort starts highest first. Always back to the first page.
 */
export function sortHref(query: DiscoverQuery, target: DiscoverSort): string {
  const flip = target === query.sortBy && target !== "trending";
  const sort: Direction = flip ? (query.sort === "desc" ? "asc" : "desc") : "desc";
  return discoverHref({ sortBy: target, sort, type: query.type, q: query.q });
}

/**
 * True when the source ignores `sortBy` for this search, so sort controls would mislead: wallet
 * addresses and @usernames list that account's launches by launch date. An exact address cannot
 * be told apart from a wallet here, and a single token has nothing to sort, so both count.
 */
export function sortIgnored(q: string | undefined): boolean {
  if (!q) return false;
  return q.startsWith("@") || normalizeAddress(q) !== null;
}

/** Where a page link goes, keeping sort, direction, type and search. */
export function pageHref(query: DiscoverQuery, offset: number): string {
  return discoverHref({ ...query, offset });
}

/** Requires proof of passing the page guard: see page-guard.ts. */
export async function loadDiscover(
  _access: PageAccess,
  query: DiscoverQuery,
): Promise<ProviderResult<DiscoverPage>> {
  void _access;
  const r = await getTokenProvider().listTokens({
    limit: PAGE_SIZE,
    sortBy: query.sortBy,
    // Trending is always highest first and desc is the default: only a real "asc" is sent.
    sort: query.sort === "asc" ? "asc" : undefined,
    offset: query.offset || undefined,
    type: query.type,
    q: query.q,
  });
  if (!r.ok) return r;
  // A rank is a position in the source's own trending list, so it is shown only when this is that
  // list (no search, no type filter).
  const ranked = query.sortBy === "trending" && !query.q && query.type === "all";
  return {
    ...r,
    data: {
      rows: r.data.tokens.map((token, i) => ({
        token,
        rank: ranked ? query.offset + i + 1 : undefined,
      })),
      hasNext: r.data.nextCursor !== null && query.offset + PAGE_SIZE <= MAX_OFFSET,
      capped: r.data.nextCursor !== null && query.offset + PAGE_SIZE > MAX_OFFSET,
      total: r.data.total,
      skipped: r.data.skipped,
    },
  };
}
