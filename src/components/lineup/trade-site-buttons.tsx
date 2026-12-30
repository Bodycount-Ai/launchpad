import {
  TRADE_SITE_LINK_PROPS,
  TRADE_SITE_NAME,
  tradeSiteBuyUrl,
  tradeSiteSellUrl,
} from "@/lib/trade-site";
import { NOPE_EDGE, SMASH_EDGE } from "./poster-style";

/**
 * Ghost it and Smash on a coin page. Bodycount does not trade: both open the coin on Uniswap in a
 * new tab, where the visitor's own wallet does the rest. No link when the address does not validate.
 */
export function TradeSiteButtons({ address, symbol }: { address: string; symbol: string }) {
  const buy = tradeSiteBuyUrl(address);
  const sell = tradeSiteSellUrl(address);
  if (!buy || !sell) return null;
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[2fr_3fr] gap-3">
        <a
          href={sell}
          {...TRADE_SITE_LINK_PROPS}
          className={`font-display text-ink-950 bg-zinc-50 py-3.5 text-center text-2xl tracking-wide uppercase active:translate-y-0.5 ${NOPE_EDGE}`}
        >
          Ghost it
          <span className="sr-only">
            : sell {symbol} on {TRADE_SITE_NAME} (opens in a new tab)
          </span>
        </a>
        <a
          href={buy}
          {...TRADE_SITE_LINK_PROPS}
          className={`font-display bg-ink-950 py-3.5 text-center text-2xl tracking-wide text-zinc-50 uppercase active:translate-y-0.5 ${SMASH_EDGE}`}
        >
          Smash →
          <span className="sr-only">
            : buy {symbol} on {TRADE_SITE_NAME} (opens in a new tab)
          </span>
        </a>
      </div>
      <p className="text-ink-950 text-xs font-semibold">
        Both open {TRADE_SITE_NAME} in a new tab, where your own wallet buys or sells.
      </p>
    </div>
  );
}
