/**
 * Display formatters. Every one takes `null`/`undefined` (the "not reported" convention of the
 * provider layer) and returns UNAVAILABLE. A missing value is never shown as 0, "-" or blank.
 */
export const UNAVAILABLE = "Unavailable";

/** Market data older than this is flagged as possibly outdated (the source's own /market window). */
export const MARKET_FRESH_MINUTES = 20;

const isNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

const compactUsd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 2,
});
const plainUsd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});
const smallUsd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumSignificantDigits: 3,
  maximumFractionDigits: 20,
});
const count = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const multiple = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** At or beyond this a plain number would be absurdly long, so it is shown in scientific notation. */
const HUGE = 1e15;
/** Below this a plain decimal would run past about 12 zeros, so it is shown in scientific notation. */
const TINY = 1e-12;
const sci = (value: number) => value.toExponential(2);

/** Large amounts: $1.23M, $456.78. */
export function formatUsd(value: number | null | undefined): string {
  if (!isNum(value)) return UNAVAILABLE;
  if (Math.abs(value) >= HUGE) return `$${sci(value)}`;
  return value >= 1_000 ? compactUsd.format(value) : plainUsd.format(value);
}

/** Token prices, which can be tiny: $0.00000430, $1.23. */
export function formatPrice(value: number | null | undefined): string {
  if (!isNum(value)) return UNAVAILABLE;
  if (value === 0) return plainUsd.format(0);
  if (value >= HUGE || (value > 0 && value < TINY)) return `$${sci(value)}`;
  return value >= 1 ? plainUsd.format(value) : smallUsd.format(value);
}

/** Signed percentage: +4.50%, -1.20%, 0.00%. */
export function formatPercent(value: number | null | undefined): string {
  if (!isNum(value)) return UNAVAILABLE;
  if (Math.abs(value) >= 1e9) return `${value > 0 ? "+" : "-"}${Math.abs(value).toExponential(2)}%`;
  const rounded = Math.round(value * 100) / 100;
  const text = Math.abs(rounded).toFixed(2);
  if (rounded > 0) return `+${text}%`;
  if (rounded < 0) return `-${text}%`;
  return `${text}%`;
}

/** Unsigned share, one decimal: 18.4%. For calculated ratios, not for tax rates. */
export function formatShare(value: number | null | undefined, digits = 1): string {
  if (!isNum(value) || value < 0) return UNAVAILABLE;
  if (value >= 1e9) return `${value.toExponential(2)}%`;
  return `${value.toFixed(digits)}%`;
}

/** A multiple with a times sign: 14.97×. Very large values use scientific notation. */
export function formatMultiple(value: number | null | undefined): string {
  if (!isNum(value) || value < 0) return UNAVAILABLE;
  if (value >= 1e9) return `${value.toExponential(2)}×`;
  return `${multiple.format(value)}×`;
}

/** Plain percentage for tax rates: 3%, 1.5%. */
export function formatRate(value: number | null | undefined): string {
  if (!isNum(value)) return UNAVAILABLE;
  return `${Number(value.toFixed(2))}%`;
}

/**
 * 24h trades: buys plus sells. null unless BOTH are reported (a missing half is not zero). A live
 * check showed the source's own "tx-h24" ordering equals this sum (20 of 20 rows).
 */
export function tradeCount(
  market: { buys24h: number | null; sells24h: number | null } | null | undefined,
): number | null {
  if (!market || !isNum(market.buys24h) || !isNum(market.sells24h)) return null;
  return market.buys24h + market.sells24h;
}

export function formatCount(value: number | null | undefined): string {
  return isNum(value) ? count.format(value) : UNAVAILABLE;
}

/** Whole minutes since `iso`, or null if `iso` is missing or not a date. Never negative. */
export function ageMinutes(iso: string | null | undefined, nowMs: number): number | null {
  if (typeof iso !== "string") return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((nowMs - t) / 60_000));
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", or "age unknown". */
export function formatAge(iso: string | null | undefined, nowMs: number): string {
  const minutes = ageMinutes(iso, nowMs);
  if (minutes === null) return "age unknown";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (60 * 24))} d ago`;
}

/** Compact age for a table cell: "<1m", "55m", "3h", "2d", or "?" when unknown. */
export function formatAgeShort(iso: string | null | undefined, nowMs: number): string {
  const minutes = ageMinutes(iso, nowMs);
  if (minutes === null) return "?";
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (60 * 24))}d`;
}

/** A length of time without "ago": "5 min", "3 h", "2 d". */
export function formatDuration(minutes: number): string {
  if (minutes < 1) return "under 1 min";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (60 * 24))} d`;
}

/** Longest wait we put into words. A longer source-provided wait is reported as "more than". */
export const MAX_WAIT_SECONDS = 300;

/**
 * A wait the SOURCE asked for (Retry-After, or our own limiter's reset), in words. Returns null when
 * there is no usable value: we never make a wait up.
 */
export function formatWait(seconds: number | null | undefined): string | null {
  if (!isNum(seconds) || seconds <= 0) return null;
  const n = Math.ceil(seconds);
  if (n > MAX_WAIT_SECONDS) return "more than 5 minutes";
  if (n <= 90) return `about ${n} ${n === 1 ? "second" : "seconds"}`;
  return `about ${Math.ceil(n / 60)} minutes`;
}

/** A retry sentence built from formatWait; "Try again shortly." when there is no real value. */
export function retryHint(seconds: number | null | undefined): string {
  const wait = formatWait(seconds);
  if (wait === null) return "Try again shortly.";
  if (wait === "more than 5 minutes") return "More than 5 minutes: please try again later.";
  return `Try again in ${wait}.`;
}

/** True when the age is known and past the freshness window. Unknown age is not "fresh". */
export function isOutdated(iso: string | null | undefined, nowMs: number): boolean {
  const minutes = ageMinutes(iso, nowMs);
  return minutes === null || minutes > MARKET_FRESH_MINUTES;
}

/** Shorten an address for display: 0x1234…abcd. */
export function shortAddress(address: string): string {
  return /^0x[0-9a-fA-F]{40}$/.test(address) ? `${address.slice(0, 6)}…${address.slice(-4)}` : "";
}

/** A token amount from a trade: 1,234 / 12.35 / 0.0123. Tiny or huge values use scientific notation. */
export function formatAmount(value: number | null | undefined): string {
  if (!isNum(value) || value < 0) return UNAVAILABLE;
  if (value >= HUGE || (value > 0 && value < TINY)) return sci(value);
  if (value >= 1000) return count.format(value);
  if (value >= 1) return value.toFixed(2);
  return value === 0 ? "0" : Number(value.toPrecision(3)).toString();
}

/** A USD amount with an explicit sign: +$12.34, -$5.10, $0.00. Missing is unavailable, never zero. */
export function formatSignedUsd(value: number | null | undefined): string {
  if (!isNum(value)) return UNAVAILABLE;
  const text = formatUsd(Math.abs(value));
  if (value > 0) return `+${text}`;
  if (value < 0) return `-${text}`;
  return text;
}
