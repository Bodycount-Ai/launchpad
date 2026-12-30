import { normalizeAddress } from "./validation";

/**
 * Bodycount does not buy or sell (owner decision, 28 Dec 2026). Smash and Ghost it open the coin on
 * Uniswap's own web app instead, on Base. Like the explorer links: one fixed https host, and only a
 * validated token address goes into the link, so no upstream text can change where it goes.
 * Anything that does not validate gets no link. Use TRADE_SITE_LINK_PROPS on the `<a>`.
 */
export const TRADE_SITE_HOST = "app.uniswap.org";
export const TRADE_SITE_NAME = "Uniswap";

/** A new tab, noopener and noreferrer: Uniswap learns nothing about the visitor's session here. */
export const TRADE_SITE_LINK_PROPS = {
  target: "_blank",
  rel: "noopener noreferrer",
} as const;

/** Uniswap's swap screen with ETH in and this coin out, on Base. */
export function tradeSiteBuyUrl(address: unknown): string | null {
  const a = normalizeAddress(address);
  return a
    ? `https://${TRADE_SITE_HOST}/swap?chain=base&inputCurrency=ETH&outputCurrency=${a}`
    : null;
}

/** Uniswap's swap screen with this coin in and ETH out, on Base. */
export function tradeSiteSellUrl(address: unknown): string | null {
  const a = normalizeAddress(address);
  return a
    ? `https://${TRADE_SITE_HOST}/swap?chain=base&inputCurrency=${a}&outputCurrency=ETH`
    : null;
}
