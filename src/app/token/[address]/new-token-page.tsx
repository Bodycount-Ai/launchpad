import { TaxBadge } from "@/components/token/tax-badge";
import { TaxNote } from "@/components/token/tax-note";
import { WarningFacts } from "@/components/token/risk-facts";
import { TokenAvatar } from "@/components/token/token-avatar";
import { TradeSiteButtons } from "@/components/lineup/trade-site-buttons";
import { EXPLORER_LINK_PROPS, EXPLORER_NAME, explorerAddressUrl } from "@/lib/explorer";
import type { NewTokenView } from "@/server/pages/new-token";

const fact = "text-xs text-zinc-400";

/**
 * A Clanker v5 token that Clanker's API does not list yet (usually minutes after launch), shown
 * from Base alone. No price, market or holder figures: those come from Clanker once it lists the
 * token, and nothing is guessed in the meantime.
 */
export function NewTokenPage({ view }: { view: Extract<NewTokenView, { kind: "on_chain" }> }) {
  const ticker = view.symbol ?? "";
  const explorer = explorerAddressUrl(view.address);
  return (
    <div className="space-y-6">
      <header className="border-ink-800 bg-ink-900/60 space-y-5 rounded-2xl border p-4 sm:p-6">
        <div className="flex min-w-0 items-center gap-3 sm:gap-4">
          <TokenAvatar symbol={ticker || "?"} imageUrl={null} size="lg" />
          <div className="min-w-0 space-y-1">
            <h1 className="font-display truncate text-2xl tracking-wide text-zinc-50 uppercase sm:text-3xl">
              {view.name ?? "New Clanker token"}{" "}
              {view.symbol ? (
                <span className="font-semibold text-zinc-400">{view.symbol}</span>
              ) : null}
            </h1>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
              <span className="border-pop/50 text-pop rounded-md border px-1.5 py-0.5 font-semibold">
                Just launched
              </span>
              <span>Pair ETH</span>
            </p>
            <p className="flex flex-wrap items-center gap-x-2 text-xs">
              <span className="text-muted font-mono break-all">{view.address}</span>
              {explorer ? (
                <a
                  href={explorer}
                  {...EXPLORER_LINK_PROPS}
                  className="text-pop font-medium hover:underline"
                >
                  {EXPLORER_NAME}
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : null}
            </p>
          </div>
        </div>
        <div className="border-ink-800 space-y-1 border-t pt-4 text-sm text-zinc-300">
          <p>
            Clanker hasn&apos;t listed this token yet. Until it does, this page shows what Bodycount
            read from Base at block {view.block.number.toLocaleString("en-US")}: the token&apos;s
            name, its tax and its trading pool.
          </p>
          <p className={fact}>
            Price, market cap, volume, holders and trades appear here once Clanker lists the token,
            usually within a few minutes. Reload the page to check.
          </p>
        </div>
        <div className="bg-accent rounded-2xl p-3">
          <TradeSiteButtons address={view.address} symbol={ticker || "this token"} />
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start">
        <aside aria-label="Tax and warnings" className="min-w-0 space-y-6 lg:col-start-2">
          <div className="border-pop/30 bg-ink-900/60 space-y-5 rounded-2xl border p-4">
            <section aria-labelledby="tax-heading" className="space-y-2">
              <h2
                id="tax-heading"
                className="text-xs font-semibold tracking-wider text-zinc-400 uppercase"
              >
                Tax
              </h2>
              <p className="text-lg">
                <TaxBadge tax={view.tax} />
              </p>
              <ul className="space-y-1">
                <li className={fact}>
                  Rates are set by the token&apos;s creator and read from its pool on Base.
                </li>
                {view.surchargeActive ? (
                  <li className="text-xs text-amber-400">
                    The launch fee protection is still on at this block, so buys cost much more for
                    now. It ends shortly after launch.
                  </li>
                ) : null}
              </ul>
              <TaxNote />
            </section>
            <section
              aria-labelledby="warn-heading"
              className="border-ink-800 space-y-2 border-t pt-4"
            >
              <h2
                id="warn-heading"
                className="text-xs font-semibold tracking-wider text-zinc-400 uppercase"
              >
                Warning tags
              </h2>
              <WarningFacts warnings={null} />
            </section>
          </div>
        </aside>
      </div>
    </div>
  );
}
