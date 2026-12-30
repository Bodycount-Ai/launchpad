/**
 * Text rules for the link-preview share cards (src/server/og). Pure functions, so the wording and
 * the fit for long tickers and big counts are tested without drawing a picture.
 */

/** Share card size: the standard link-preview image. */
export const SHARE_CARD_SIZE = { width: 1200, height: 630 } as const;

/**
 * The card fonts carry Latin letters only, so anything else (emoji, other scripts) is dropped
 * rather than drawn as empty boxes. Spaces are squeezed and the text is trimmed.
 */
export function cardText(value: string | null | undefined, max: number): string {
  const kept = (value ?? "")
    .replace(/[^\u0020-\u007e\u00a0-\u017f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (kept.length <= max) return kept;
  return `${kept.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** The ticker as the card shows it: "$KELLYCLAUDE". Falls back to the name, then "COIN". */
export function cardTicker(symbol: string, name: string, max = 16): string {
  const text = cardText(symbol, max) || cardText(name, max) || "COIN";
  return `$${text.replace(/^\$+/, "").toUpperCase()}`;
}

/**
 * Font size for the big ticker so it fits `width` pixels. Anton letters average about 0.47 of the
 * font size, so long tickers shrink, never below `min`.
 */
export function tickerFontSize(ticker: string, width: number, max: number, min: number): number {
  const fit = Math.floor(width / (Math.max(1, ticker.length) * 0.47));
  return Math.max(min, Math.min(max, fit));
}

/**
 * The clicker's digit windows: the body count padded to 5 digits ("07973"). Bigger counts get one
 * window per digit, up to 7 (9,999,999); beyond that every window shows 9. null = no count yet,
 * shown as dashes.
 */
export function clickerDigits(holders: number | null): string[] {
  if (holders == null || !Number.isFinite(holders) || holders < 0) return ["–", "–", "–", "–", "–"];
  const whole = Math.min(Math.floor(holders), 9_999_999);
  return String(whole).padStart(5, "0").split("");
}

/** The first letter or digit of the ticker, for the lineup's head. */
export function cardInitial(symbol: string, name: string): string {
  const source = `${cardText(symbol, 40)}${cardText(name, 40)}`;
  const match = source.match(/[A-Za-z0-9]/);
  return match ? match[0].toUpperCase() : "?";
}

const COUNT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** "7,973 bodies", "1 body". */
export function bodiesText(holders: number): string {
  const n = Math.floor(holders);
  return `${COUNT.format(n)} ${n === 1 ? "body" : "bodies"}`;
}

/** The coin card's two caption lines, under the ticker. */
export function coinCaption(holders: number | null): { kicker: string; lines: [string, string] } {
  if (holders == null || !Number.isFinite(holders) || holders < 0) {
    return {
      kicker: "THE DOOR JUST OPENED",
      lines: ["No body count yet.", "Be the first one through the door."],
    };
  }
  if (Math.floor(holders) === 0) {
    return {
      kicker: "THE DOOR JUST OPENED",
      lines: ["Nobody's in yet.", "Be the first one through the door."],
    };
  }
  return {
    kicker: "THE DOOR'S BEEN BUSY",
    lines: [
      `${bodiesText(holders)} clicked in, and`,
      holders >= 100 ? "the line still goes round the block." : "the night's only getting started.",
    ],
  };
}
