import Link from "next/link";
import { EXPLORER_LINK_PROPS, EXPLORER_NAME, explorerAddressUrl } from "@/lib/explorer";
import {
  UNAVAILABLE,
  formatAge,
  formatCount,
  formatPercent,
  formatSignedUsd,
  formatUsd,
  shortAddress,
} from "@/lib/format";
import { tradersHref } from "@/server/pages/token-query";
import {
  TRADER_PERIODS,
  TRADER_SORTS,
  type TraderPeriod,
  type TradersSnapshot,
  type TraderSort,
} from "@/server/providers/types";
import { Freshness } from "./freshness";
import { Unavailable } from "./unavailable";

export const PERIOD_LABELS: Record<TraderPeriod, string> = {
  day: "Last 24 hours",
  week: "Last 7 days",
  month: "Last 30 days",
};
export const SORT_LABELS: Record<TraderSort, string> = {
  volume: "Most volume",
  profit: "Biggest realized profit",
  loss: "Biggest realized loss",
};
const CACHE_NOTE: Record<TraderPeriod, string> = {
  day: "5 minutes",
  week: "15 minutes",
  month: "15 minutes",
};

function chip(active: boolean) {
  return active
    ? "rounded-lg bg-zinc-100 px-3 py-1 text-sm text-zinc-900"
    : "rounded-lg border border-ink-700 px-3 py-1 text-sm text-zinc-300 hover:bg-ink-800";
}

/** Period and ranking choices as plain links (no script): the current ones are marked. */
export function TradersNav({
  address,
  period,
  sort,
}: {
  address: string;
  period: TraderPeriod;
  sort: TraderSort;
}) {
  return (
    <div className="space-y-2">
      <nav aria-label="Trader period" className="flex flex-wrap gap-2">
        {TRADER_PERIODS.map((p) => (
          <Link
            key={p}
            href={tradersHref(address, p, sort)}
            prefetch={false}
            aria-current={p === period ? "true" : undefined}
            className={chip(p === period)}
          >
            {PERIOD_LABELS[p]}
          </Link>
        ))}
      </nav>
      <nav aria-label="Trader ranking" className="flex flex-wrap gap-2">
        {TRADER_SORTS.map((s) => (
          <Link
            key={s}
            href={tradersHref(address, period, s)}
            prefetch={false}
            aria-current={s === sort ? "true" : undefined}
            className={chip(s === sort)}
          >
            {SORT_LABELS[s]}
          </Link>
        ))}
      </nav>
    </div>
  );
}

function Value({ text }: { text: string }) {
  return text === UNAVAILABLE ? <Unavailable /> : <>{text}</>;
}

function Wallet({ address }: { address: string }) {
  const href = explorerAddressUrl(address);
  return href ? (
    <a
      href={href}
      {...EXPLORER_LINK_PROPS}
      className="font-mono whitespace-nowrap text-zinc-200 underline"
      title={`${address} on ${EXPLORER_NAME}`}
    >
      {shortAddress(address)}
      <span className="sr-only"> (opens {EXPLORER_NAME} in a new tab)</span>
    </a>
  ) : (
    <span className="font-mono text-zinc-200">{shortAddress(address)}</span>
  );
}

const tag =
  "mt-1 mr-1 inline-block rounded border border-ink-700 px-1.5 py-0.5 text-xs whitespace-nowrap text-zinc-300 md:mt-0 md:mr-0 md:ml-2";

const plural = (n: number, one: string) => `${formatCount(n)} ${one}${n === 1 ? "" : "s"}`;

/**
 * The top traders tab for a token whose data loaded. Everything shown is the source's own figure
 * for the chosen period and ranking, in the source's order: nothing is re-ranked, summed or
 * estimated here. Missing figures are unavailable, never zero. Not a leaderboard of skill and not
 * a signal to copy anyone.
 */
export function TradersView({
  snapshot,
  address,
  period,
  sort,
  fetchedAt,
  stale,
  staleCause,
  nowMs,
}: {
  snapshot: TradersSnapshot;
  address: string;
  period: TraderPeriod;
  sort: TraderSort;
  /** When WE fetched it (ms): the source gives no snapshot time. */
  fetchedAt: number;
  stale: boolean;
  staleCause?: "local_budget" | "upstream";
  nowMs: number;
}) {
  const fetchedIso = new Date(fetchedAt).toISOString();
  const age = (
    <p className="text-xs">
      <span className="text-zinc-400">
        Trader data fetched {formatAge(fetchedIso, nowMs)}. The source gives no snapshot time and
        caches this view for up to {CACHE_NOTE[period]}.
      </span>{" "}
      {stale ? (
        <Freshness updatedAt={fetchedIso} stale staleCause={staleCause} nowMs={nowMs} />
      ) : null}
    </p>
  );
  const nav = <TradersNav address={address} period={period} sort={sort} />;

  if (!snapshot.available) {
    return (
      <div className="space-y-4">
        {nav}
        <p className="border-ink-800 bg-ink-900/60 rounded-xl border p-4 text-sm text-zinc-400">
          The data source does not provide trader data for this token. This does not mean nobody has
          traded it.
        </p>
        {age}
      </div>
    );
  }

  const { traders } = snapshot;
  const empty =
    sort === "profit"
      ? "The source lists no wallets with a realized profit in this period."
      : sort === "loss"
        ? "The source lists no wallets with a realized loss in this period."
        : "The source lists no wallets for this period.";

  return (
    <div className="space-y-4">
      {nav}
      {traders.length === 0 ? (
        <p className="border-ink-800 bg-ink-900/60 rounded-xl border p-4 text-sm text-zinc-400">
          {empty}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs md:text-sm">
            <caption className="sr-only">
              {SORT_LABELS[sort]}, {PERIOD_LABELS[period].toLowerCase()}, in the source&apos;s order
            </caption>
            <thead className="text-xs text-zinc-400">
              <tr>
                <th scope="col" className="py-2 pr-1 md:pr-2">
                  #
                </th>
                <th scope="col" className="px-1 py-2 md:px-2">
                  Wallet
                </th>
                <th scope="col" className="px-1 py-2 text-right md:px-2">
                  Volume
                </th>
                <th scope="col" className="hidden px-2 py-2 text-right md:table-cell">
                  Bought
                </th>
                <th scope="col" className="hidden px-2 py-2 text-right md:table-cell">
                  Sold
                </th>
                <th scope="col" className="hidden px-2 py-2 text-right md:table-cell">
                  Buys / sells
                </th>
                <th scope="col" className="py-2 pl-1 text-right md:pl-2">
                  Realized
                </th>
              </tr>
            </thead>
            <tbody className="divide-ink-800 divide-y">
              {traders.map((t, i) => (
                <tr key={`${t.address}:${i}`}>
                  <td className="py-2 pr-1 text-zinc-400 tabular-nums md:pr-2">{i + 1}</td>
                  <td className="px-1 py-2 md:px-2">
                    <Wallet address={t.address} />
                    {t.label ? <span className={tag}>{t.label}</span> : null}
                    {t.isBot ? <span className={tag}>Bot (per source)</span> : null}
                  </td>
                  <td className="px-1 py-2 text-right tabular-nums md:px-2">
                    <Value text={formatUsd(t.volumeUsd)} />
                    <span className="text-muted block text-xs whitespace-nowrap md:hidden">
                      {plural(t.buys, "buy")} · {plural(t.sells, "sell")}
                    </span>
                  </td>
                  <td className="hidden px-2 py-2 text-right tabular-nums md:table-cell">
                    <Value text={formatUsd(t.boughtUsd)} />
                  </td>
                  <td className="hidden px-2 py-2 text-right tabular-nums md:table-cell">
                    <Value text={formatUsd(t.soldUsd)} />
                  </td>
                  <td className="hidden px-2 py-2 text-right tabular-nums md:table-cell">
                    {formatCount(t.buys)} / {formatCount(t.sells)}
                  </td>
                  <td className="py-2 pl-1 text-right tabular-nums md:pl-2">
                    <Value text={formatSignedUsd(t.realizedProfitUsd)} />
                    <span className="text-muted block text-xs">
                      {t.sells === 0 ? (
                        "no sells"
                      ) : t.realizedProfitPercent === null ? (
                        <Unavailable />
                      ) : (
                        formatPercent(t.realizedProfitPercent)
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="text-muted space-y-1 text-xs">
        <p>
          {SORT_LABELS[sort]}, {PERIOD_LABELS[period].toLowerCase()}: up to 50 wallets in the
          source&apos;s own order (# is the position in its list for this ranking). Figures are the
          source&apos;s (it says they come from Codex), in USD for the period; Bodycount does not
          re-rank, add up or estimate anything.
        </p>
        <p>
          Realized profit or loss covers only what a wallet sold in the period. The
          percentage&apos;s basis is not documented by the source; it appears to be measured against
          the cost of what the wallet sold (inferred from sample figures, not confirmed). A wallet
          with no sells shows the source&apos;s zero, which is not a result. The profit and loss
          rankings list only wallets with a realized profit or loss, so they can be short or empty.
          A figure the source does not have is shown as unavailable.
        </p>
        <p>
          Wallets are not identified: a labelled wallet is not necessarily a person, and the bot tag
          is the source&apos;s. This is activity data, not a measure of skill, advice or a reason to
          follow any wallet. Wallet links open {EXPLORER_NAME}, a third-party site.
        </p>
      </div>
      {age}
    </div>
  );
}
