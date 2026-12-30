import Link from "next/link";
import {
  EXPLORER_LINK_PROPS,
  EXPLORER_NAME,
  explorerAddressUrl,
  explorerTxUrl,
} from "@/lib/explorer";
import {
  UNAVAILABLE,
  formatAge,
  formatAmount,
  formatAgeShort,
  formatPrice,
  formatUsd,
  shortAddress,
} from "@/lib/format";
import { tradesHref } from "@/server/pages/token-query";
import type { TradesPage } from "@/server/providers/types";
import { Freshness } from "./freshness";
import { Unavailable } from "./unavailable";

/** Unix seconds to an ISO string, or null if it is not a representable date. */
function isoFromSeconds(seconds: number): string | null {
  const d = new Date(seconds * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function Value({ text }: { text: string }) {
  return text === UNAVAILABLE ? <Unavailable /> : <>{text}</>;
}

function Time({ seconds, nowMs }: { seconds: number; nowMs: number }) {
  const iso = isoFromSeconds(seconds);
  if (!iso) return <Unavailable />;
  return (
    <time dateTime={iso} title={`${iso.slice(0, 19).replace("T", " ")} UTC`}>
      <span className="md:hidden">{formatAgeShort(iso, nowMs)}</span>
      <span className="hidden md:inline">{iso.slice(0, 16).replace("T", " ")} UTC</span>
    </time>
  );
}

function Maker({ address }: { address: string }) {
  const href = explorerAddressUrl(address);
  return href ? (
    <a
      href={href}
      {...EXPLORER_LINK_PROPS}
      className="font-mono text-zinc-200 underline"
      title={`${address} on ${EXPLORER_NAME}`}
    >
      {shortAddress(address)}
      <span className="sr-only"> (opens {EXPLORER_NAME} in a new tab)</span>
    </a>
  ) : (
    <span className="font-mono text-zinc-200">{shortAddress(address)}</span>
  );
}

function TxLink({ hash }: { hash: string }) {
  const href = explorerTxUrl(hash);
  return href ? (
    <a href={href} {...EXPLORER_LINK_PROPS} className="text-zinc-200 underline">
      View
      <span className="sr-only"> transaction on {EXPLORER_NAME} (opens in a new tab)</span>
    </a>
  ) : (
    <Unavailable />
  );
}

/**
 * The trades tab for a token whose data loaded. `cursor` is the cursor of THIS page (undefined
 * for the newest). Every state is explicit: not indexed by the source, no trades, a page of
 * trades with or without older ones. Values are shown exactly as the source gives them.
 */
export function TradesView({
  page,
  address,
  cursor,
  fetchedAt,
  stale,
  staleCause,
  nowMs,
}: {
  page: TradesPage;
  address: string;
  cursor?: string;
  /** When WE fetched it (ms). */
  fetchedAt: number;
  stale: boolean;
  staleCause?: "local_budget" | "upstream";
  nowMs: number;
}) {
  const fetchedIso = new Date(fetchedAt).toISOString();
  const age = (
    <p className="text-xs">
      <span className="text-zinc-400">Trades fetched {formatAge(fetchedIso, nowMs)}.</span>{" "}
      {stale ? (
        <Freshness updatedAt={fetchedIso} stale staleCause={staleCause} nowMs={nowMs} />
      ) : null}
    </p>
  );

  if (!page.available) {
    return (
      <div className="space-y-2">
        <p className="border-ink-800 bg-ink-900/60 rounded-xl border p-4 text-sm text-zinc-400">
          The data source does not provide trades for this token. This does not mean nobody has
          traded it.
        </p>
        {age}
      </div>
    );
  }

  const newer = cursor ? (
    <Link href={tradesHref(address)} prefetch={false} className="underline">
      Back to the newest trades
    </Link>
  ) : null;
  const older = page.nextCursor ? (
    <Link href={tradesHref(address, page.nextCursor)} prefetch={false} className="underline">
      Older trades
    </Link>
  ) : null;
  const nav =
    newer || older ? (
      <nav aria-label="Trades pages" className="flex flex-wrap gap-4 text-sm text-zinc-300">
        {newer}
        {older}
      </nav>
    ) : null;

  return (
    <div className="space-y-4">
      {page.trades.length === 0 ? (
        <p className="border-ink-800 bg-ink-900/60 rounded-xl border p-4 text-sm text-zinc-400">
          The data source returned no trades {cursor ? "on this page" : "for this token"}.
        </p>
      ) : (
        <table className="w-full text-left text-xs md:text-sm">
          <caption className="sr-only">Recent trades, newest first</caption>
          <thead className="text-xs text-zinc-400">
            <tr>
              <th scope="col" className="py-2 pr-1 md:pr-2">
                Time
              </th>
              <th scope="col" className="px-1 py-2 md:px-2">
                Side
              </th>
              <th scope="col" className="px-1 py-2 text-right md:px-2">
                Tokens
              </th>
              <th scope="col" className="px-1 py-2 text-right md:px-2">
                Price
              </th>
              <th scope="col" className="px-1 py-2 text-right md:px-2">
                Value
              </th>
              <th scope="col" className="hidden px-1 py-2 md:table-cell md:px-2">
                Wallet
              </th>
              <th scope="col" className="py-2 pl-1 md:pl-2">
                Tx
              </th>
            </tr>
          </thead>
          <tbody className="divide-ink-800 divide-y">
            {page.trades.map((t, i) => (
              <tr key={`${t.id}:${i}`}>
                <td className="py-2 pr-1 whitespace-nowrap text-zinc-300 tabular-nums md:pr-2">
                  <Time seconds={t.timestamp} nowMs={nowMs} />
                </td>
                <td className="px-1 py-2 text-zinc-100 md:px-2">
                  {t.side === "buy" ? "Buy" : "Sell"}
                </td>
                <td className="px-1 py-2 text-right tabular-nums md:px-2">
                  <Value text={formatAmount(t.amount)} />
                </td>
                <td className="px-1 py-2 text-right tabular-nums md:px-2">
                  <Value text={formatPrice(t.priceUsd)} />
                </td>
                <td className="px-1 py-2 text-right tabular-nums md:px-2">
                  <Value text={formatUsd(t.valueUsd)} />
                </td>
                <td className="hidden px-1 py-2 md:table-cell md:px-2">
                  <Maker address={t.maker} />
                </td>
                <td className="py-2 pl-1 md:pl-2">
                  <TxLink hash={t.txHash} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {nav}

      <div className="text-muted space-y-1 text-xs">
        <p>
          Trades of the token&apos;s top pool only, newest first, as the source reports them: this
          is not a complete history. Buy and sell are from the token&apos;s side. Prices and USD
          values are the source&apos;s own figures, not checked by Bodycount. Times are UTC.
        </p>
        <p>
          Older pages are available only while Bodycount still remembers the source&apos;s cursor
          for them; after that, start again from the newest trades.
        </p>
        <p>Transaction and wallet links open {EXPLORER_NAME}, a third-party site.</p>
      </div>
      {age}
    </div>
  );
}
