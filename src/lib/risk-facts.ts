import type { TokenTax } from "@/server/providers/types";

/**
 * Factual tax and warning-tag information, derived only from what the source reported for a token
 * plus Clanker's own documentation (https://docs.clanker.world, read 2026-12-15). Nothing here
 * scores, ranks or classifies a token, and nothing is advice.
 */

/** The only launch type whose API record carries tax data (Clanker v5). */
export const V5_LAUNCH_TYPE = "clanker_tax";

/** Buy/sell tax bounds in the current launch policy for NEW v5 launches (documented, percent). */
export const TAX_BOUNDS_PERCENT = { min: 1, max: 10 } as const;

/**
 * Meanings of the four warning tags Clanker documents ("Tags at a glance" table), kept close to
 * the documentation's wording. A Map, so a tag called "constructor" or "__proto__" is simply
 * unknown. Matching is exact: a different case or spelling is an unknown tag.
 */
export const WARNING_TAG_MEANINGS: ReadonlyMap<string, string> = new Map([
  ["UNUSUAL_TICK", "The starting price doesn't match a standard launch."],
  ["UNUSUAL_PAIR_ADDRESS", "The pair token isn't a supported quote token."],
  ["MISSING_POOL_CONFIG", "The pool's launch data couldn't be found."],
  ["UNUSUAL_POSITIONS", "The pool setup doesn't match a standard configuration."],
]);

export type TaxFacts =
  | {
      kind: "reported";
      buyPercent: number;
      sellPercent: number;
      /** Outside the documented 1% to 10% range for new v5 launches (shown as reported). */
      buyOutsideBounds: boolean;
      sellOutsideBounds: boolean;
    }
  /** A v5 token whose record had no usable tax figures. Not the same as "no tax". */
  | { kind: "missing_v5" }
  /** Another launch type: the source reports tax for v5 only. Not the same as "no tax". */
  | { kind: "not_reported"; launchType: string };

const outside = (p: number) => p < TAX_BOUNDS_PERCENT.min || p > TAX_BOUNDS_PERCENT.max;

export function taxFacts(launchType: string, tax: TokenTax | null): TaxFacts {
  if (tax) {
    return {
      kind: "reported",
      buyPercent: tax.buyPercent,
      sellPercent: tax.sellPercent,
      buyOutsideBounds: outside(tax.buyPercent),
      sellOutsideBounds: outside(tax.sellPercent),
    };
  }
  return launchType === V5_LAUNCH_TYPE
    ? { kind: "missing_v5" }
    : { kind: "not_reported", launchType };
}

export interface WarningFact {
  tag: string;
  /** Clanker's documented meaning, or null for a tag we do not recognise. */
  meaning: string | null;
}

export type WarningFacts =
  /** The source did not report the field. Not the same as "no warnings". */
  | { kind: "unavailable" }
  /** The source reported an empty list. Not a statement of safety. */
  | { kind: "none" }
  | { kind: "tags"; items: WarningFact[]; unknownCount: number };

export function warningFacts(warnings: readonly string[] | null): WarningFacts {
  if (warnings === null) return { kind: "unavailable" };
  const unique = [...new Set(warnings)];
  if (unique.length === 0) return { kind: "none" };
  const items = unique.map((tag) => ({ tag, meaning: WARNING_TAG_MEANINGS.get(tag) ?? null }));
  return { kind: "tags", items, unknownCount: items.filter((i) => i.meaning === null).length };
}
