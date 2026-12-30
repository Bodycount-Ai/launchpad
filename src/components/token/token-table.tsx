import Link from "next/link";
import type { ReactNode } from "react";
import {
  formatCount,
  formatPercent,
  formatPrice,
  formatUsd,
  shortAddress,
  tradeCount,
} from "@/lib/format";
import { sortHref, type DiscoverQuery, type DiscoverSort } from "@/server/pages/discover";
import type { Token } from "@/server/providers/types";
import { LaunchAgeCell, MarketOldMark } from "./age-cell";
import { MarketDataSummary } from "./freshness";
import { TaxBadge } from "./tax-badge";
import { TaxNote } from "./tax-note";
import { TokenAvatar } from "./token-avatar";
import { Unavailable } from "./unavailable";
import { WarningTags } from "./warning-tags";
import { WarningsNote } from "./warnings-note";

export interface TokenRow {
  token: Token;
  /** Position in the source's own ranking, when it provides one. */
  rank?: number;
}

function Value({ text }: { text: string }) {
  return text === "Unavailable" ? <Unavailable /> : <>{text}</>;
}

/** A 24h change as a coloured pill. The sign is always in the text, never colour alone. */
export function Change({
  value,
  pill = false,
}: {
  value: number | null | undefined;
  pill?: boolean;
}) {
  const text = formatPercent(value);
  if (text === "Unavailable") return <Unavailable />;
  const up = text.startsWith("+");
  const down = text.startsWith("-");
  const tone = up ? "text-emerald-400" : down ? "text-rose-400" : "text-zinc-300";
  if (!pill) return <span className={tone}>{text}</span>;
  const bg = up ? "bg-emerald-400/10" : down ? "bg-rose-400/10" : "bg-ink-800";
  return (
    <span className={`rounded-lg px-1.5 py-0.5 text-xs font-semibold tabular-nums ${tone} ${bg}`}>
      {text}
    </span>
  );
}

/**
 * A column header. With a sort query it is a link to sort by that column (the active one flips
 * direction, with `aria-sort`); without one it is plain text.
 */
function Th({
  label,
  target,
  query,
  right = false,
}: {
  label: string;
  target?: DiscoverSort;
  query?: DiscoverQuery;
  right?: boolean;
}) {
  const cls = `px-3 py-2.5 font-medium whitespace-nowrap${right ? " text-right" : ""}`;
  if (!target || !query) return <th className={cls}>{label}</th>;
  const active = query.sortBy === target;
  const ariaSort = active ? (query.sort === "asc" ? "ascending" : "descending") : undefined;
  return (
    <th className={cls} aria-sort={ariaSort}>
      <Link
        href={sortHref(query, target)}
        prefetch={false}
        className={`hover:text-zinc-100 ${active ? "text-pop" : ""}`}
      >
        {label}
        {active ? <span aria-hidden="true"> {query.sort === "asc" ? "↑" : "↓"}</span> : null}
      </Link>
    </th>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-zinc-400">{label}</div>
      <div className="truncate text-sm text-zinc-100 tabular-nums">{children}</div>
    </div>
  );
}

/**
 * Token list: cards below `lg`, a dense sortable table from `lg` up. Tax and warnings are always
 * visible on every card and row (they never sit behind a click), and every missing market number
 * renders as "Unavailable". Token names and symbols are untrusted upstream text; they are
 * sanitised by the provider and rendered as plain text by React.
 */
export function TokenTable({
  rows,
  nowMs,
  sortQuery,
}: {
  rows: TokenRow[];
  nowMs: number;
  /** When given, the sortable column headers become sort links. */
  sortQuery?: DiscoverQuery;
}) {
  const ranked = rows.some((r) => r.rank !== undefined);
  return (
    <div className="space-y-3">
      {/* Below lg: cards, so price, 24h change, tax and warnings are all visible without
          sideways scrolling. */}
      <ul
        aria-label="Clanker tokens on Base"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:hidden"
      >
        {rows.map(({ token, rank }) => (
          <li
            key={token.address}
            className="border-ink-800 bg-ink-900 hover:bg-ink-850 relative min-w-0 space-y-3 rounded-xl border p-3 transition-colors"
          >
            <div className="flex items-start gap-3">
              <TokenAvatar symbol={token.symbol} imageUrl={token.imageUrl} />
              <div className="min-w-0 flex-1">
                <Link
                  href={`/token/${token.address}`}
                  prefetch={false}
                  title={token.name}
                  className="block truncate font-semibold text-zinc-50 after:absolute after:inset-0 after:content-['']"
                >
                  {rank !== undefined ? `${rank}. ` : ""}
                  {token.name}
                </Link>
                <div className="truncate text-xs text-zinc-400">
                  {token.symbol} · <span className="font-mono">{shortAddress(token.address)}</span>
                </div>
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <div className="font-semibold text-zinc-50">
                  <Value text={formatPrice(token.market?.priceUsd)} />
                  <MarketOldMark market={token.market} nowMs={nowMs} />
                </div>
                <div className="mt-0.5">
                  <Change value={token.market?.priceChange24hPercent} pill />
                </div>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <Stat label="Mcap">
                <Value text={formatUsd(token.market?.marketCapUsd)} />
              </Stat>
              <Stat label="Vol 24h">
                <Value text={formatUsd(token.market?.volume24hUsd)} />
              </Stat>
              <Stat label="Trades">
                <Value text={formatCount(tradeCount(token.market))} />
              </Stat>
            </div>
            <div className="border-ink-800 relative flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-3 text-xs">
              <TaxBadge tax={token.tax} />
              <WarningTags warnings={token.warnings} />
              <span className="ml-auto text-zinc-400">
                Age <LaunchAgeCell deployedAt={token.deployedAt} nowMs={nowMs} />
              </span>
            </div>
          </li>
        ))}
      </ul>
      <div className="border-ink-800 bg-ink-900 hidden overflow-x-auto rounded-xl border lg:block">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Clanker tokens on Base</caption>
          <thead className="border-ink-800 bg-ink-850 border-b text-xs text-zinc-400">
            <tr>
              {ranked ? <th className="px-3 py-2.5 font-medium">#</th> : null}
              <th className="px-3 py-2.5 font-medium">Token</th>
              <th className="px-3 py-2.5 text-right font-medium">Price</th>
              <Th label="24h change" target="price-percent-h24" query={sortQuery} right />
              <Th label="Market cap" target="market-cap" query={sortQuery} right />
              <Th label="24h volume" target="volume-h24" query={sortQuery} right />
              <Th label="Liquidity" target="liquidity" query={sortQuery} right />
              <Th label="24h trades" target="tx-h24" query={sortQuery} right />
              <th className="px-3 py-2.5 font-medium">Tax</th>
              <th className="px-3 py-2.5 font-medium">Warnings</th>
              <th className="px-3 py-2.5 font-medium" title="Time since the token launched">
                Age
              </th>
            </tr>
          </thead>
          <tbody className="divide-ink-800 divide-y">
            {rows.map(({ token, rank }) => (
              <tr key={token.address} className="hover:bg-ink-850 align-middle">
                {ranked ? (
                  <td className="text-muted px-3 py-2.5 text-xs tabular-nums">{rank ?? ""}</td>
                ) : null}
                <th scope="row" className="px-3 py-2.5 font-normal">
                  <div className="flex items-center gap-3">
                    <TokenAvatar symbol={token.symbol} imageUrl={token.imageUrl} />
                    <div className="min-w-0">
                      <Link
                        href={`/token/${token.address}`}
                        prefetch={false}
                        className="hover:text-pop block max-w-56 truncate font-semibold text-zinc-50"
                      >
                        {token.name}
                      </Link>
                      <div className="flex items-center gap-1.5 text-xs text-zinc-400">
                        <span className="max-w-40 truncate">
                          {token.symbol} ·{" "}
                          <span className="font-mono">{shortAddress(token.address)}</span>
                        </span>
                        <span className="border-ink-700 rounded border px-1 font-mono text-[10px] text-zinc-400">
                          {token.launchType}
                        </span>
                      </div>
                    </div>
                  </div>
                </th>
                <td className="px-3 py-2.5 text-right font-medium whitespace-nowrap text-zinc-50 tabular-nums">
                  <Value text={formatPrice(token.market?.priceUsd)} />
                  <MarketOldMark market={token.market} nowMs={nowMs} />
                </td>
                <td className="px-3 py-2.5 text-right">
                  <Change value={token.market?.priceChange24hPercent} pill />
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  <Value text={formatUsd(token.market?.marketCapUsd)} />
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  <Value text={formatUsd(token.market?.volume24hUsd)} />
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  <Value text={formatUsd(token.market?.liquidityUsd)} />
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  <Value text={formatCount(tradeCount(token.market))} />
                </td>
                <td className="px-3 py-2.5 text-xs">
                  <TaxBadge tax={token.tax} />
                </td>
                <td className="max-w-48 px-3 py-2.5 text-xs">
                  <WarningTags warnings={token.warnings} />
                </td>
                <td className="px-3 py-2.5 text-xs whitespace-nowrap">
                  <LaunchAgeCell deployedAt={token.deployedAt} nowMs={nowMs} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="space-y-1 pt-1">
        <MarketDataSummary
          updatedAts={rows.flatMap((r) => (r.token.market ? [r.token.market.updatedAt] : []))}
          nowMs={nowMs}
        />
        <TaxNote />
        <WarningsNote />
      </div>
    </div>
  );
}
