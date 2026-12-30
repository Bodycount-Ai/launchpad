/** Plain helpers for the poster look, usable from server and browser code alike. */

/** Rough, hand-cut edges for the two big buttons (Tailwind classes, so the CSP is untouched). */
export const NOPE_EDGE =
  "[clip-path:polygon(1%_6%,9%_0,22%_5%,38%_1%,55%_4%,71%_0,86%_5%,99%_1%,100%_30%,98%_62%,100%_96%,84%_100%,66%_95%,48%_100%,31%_96%,15%_100%,2%_95%,0_64%,2%_33%)]";
export const SMASH_EDGE =
  "[clip-path:polygon(0_4%,12%_0,27%_5%,44%_1%,60%_5%,77%_0,92%_4%,100%_0,99%_35%,100%_70%,98%_100%,81%_96%,63%_100%,46%_95%,29%_100%,13%_96%,0_100%,2%_66%,0_31%)]";

/** Giant ticker type, one step smaller for longer tickers so it never runs into the price. */
export function tickerSize(symbol: string): string {
  const n = Array.from(symbol).length;
  if (n <= 5) return "text-7xl";
  if (n <= 7) return "text-6xl";
  if (n <= 9) return "text-5xl";
  return "text-4xl";
}
