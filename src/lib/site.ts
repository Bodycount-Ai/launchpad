/** Single source of truth for product-wide constants. */

export const SITE = {
  name: "Bodycount AI",
  domain: "bodycountai.lol",
  /** The main address. bodycountai.lol redirects here (Vercel, 308), as Bodycount does. */
  url: "https://www.bodycountai.lol",
  tagline: "The Clanker launchpad that keeps count",
  description:
    "Bodycount AI is a Clanker launchpad on Base where every coin wears its body count, the number of wallets holding it. Nope or Smash new coins one at a time, let the AI write the name, ticker and story and draw the logo, launch it with one wallet confirmation, and claim 80% of the trading fees it earns.",
} as const;

/**
 * The `source` Bodycount sends to Clanker's prepare endpoint. Clanker records it on chain as the
 * launch context's platform, which is how the Launches page finds Bodycount launches. Anyone can
 * send the same value, so it labels a launch; it does not prove who made it.
 */
export const LAUNCH_SOURCE = "bodycount";

/** The only chain supported in the first release (Base mainnet). */
export const BASE_CHAIN_ID = 8453;

/** Rendered in the site footer on every page. */
export const DISCLAIMER = {
  risk: "Information only, not financial advice. Tokens can lose all value and some charge buy and sell taxes. Do your own research.",
} as const;

/**
 * How buy/sell tax may be described anywhere it is shown. The tax is the creator-set rate from the
 * API (`buyTaxRate`/`sellTaxRate`). Clanker's docs describe that tax as INCLUDING Clanker's own fee
 * (a share of the tax, not an addition to it; whether the API field is exactly that figure is not
 * verified). It is NOT the total cost of a trade: it excludes the launch-time sniper fee (first
 * ~20 s, when the creator enabled it), slippage, price impact and gas. Never label it "total",
 * "all-in" or "trading cost".
 */
export const TAX_NOTE =
  "Buy/sell tax is the rate set by the token's creator. Clanker's docs describe it as including Clanker's own fee. It does not include the launch-time anti-snipe fee, slippage, price impact or gas, so it is not the total cost of a trade. In a buy preview, the effective buy tax is the rate the contract charges at that block, and it includes the anti-snipe surcharge whenever that is non-zero.";

/** Clanker's own description of its warning tags (fixed link; the only docs link we show). */
export const WARNING_TAGS_DOCS_URL =
  "https://docs.clanker.world/general/clanker.world-warning-tags";
