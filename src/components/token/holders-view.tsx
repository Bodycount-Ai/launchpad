import { EXPLORER_LINK_PROPS, EXPLORER_NAME, explorerAddressUrl } from "@/lib/explorer";
import { UNAVAILABLE, formatAge, formatCount, formatShare, shortAddress } from "@/lib/format";
import { creatorHoldings } from "@/lib/concentration";
import { listedShare } from "@/lib/holders";
import type { HoldersSnapshot } from "@/server/providers/types";
import { ConcentrationWarning } from "./concentration-warning";
import { Freshness } from "./freshness";
import { Unavailable } from "./unavailable";

function Cell({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="border-ink-800 bg-ink-900/60 rounded-xl border p-3">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className="mt-1 text-base text-zinc-100 tabular-nums">
        {value === UNAVAILABLE ? <Unavailable /> : value}
      </dd>
      {note ? <dd className="text-muted mt-1 text-xs">{note}</dd> : null}
    </div>
  );
}

/** A share of supply as a thin bar. SVG attributes only (no inline style). */
function ShareBar({ percent }: { percent: number }) {
  const w = Math.min(100, Math.max(0, percent));
  return (
    <svg viewBox="0 0 100 3" preserveAspectRatio="none" aria-hidden="true" className="h-1.5 w-full">
      <rect x="0" y="0" width="100" height="3" className="fill-zinc-800" />
      <rect x="0" y="0" width={w} height="3" className="fill-zinc-400" />
    </svg>
  );
}

function Wallet({ address }: { address: string }) {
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

/**
 * The holders tab for a token whose data loaded. Every state is explicit: "disabled" (the source
 * keeps no list), an enabled list with no rows, and the normal case. Shares are percentages of
 * total supply as the source reports them; the labels are the source's own (sanitised) names.
 */
export function HoldersView({
  snapshot,
  fetchedAt,
  stale,
  staleCause,
  nowMs,
}: {
  snapshot: HoldersSnapshot;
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
        Holder data fetched {formatAge(fetchedIso, nowMs)}. The source gives no snapshot time.
      </span>{" "}
      {stale ? (
        <Freshness updatedAt={fetchedIso} stale staleCause={staleCause} nowMs={nowMs} />
      ) : null}
    </p>
  );

  if (snapshot.status === "disabled") {
    return (
      <div className="space-y-2">
        <p className="border-ink-800 bg-ink-900/60 rounded-xl border p-4 text-sm text-zinc-400">
          The data source keeps no holder list for this token, so there is nothing to show. This
          does not mean the token has no holders.
        </p>
        {age}
      </div>
    );
  }

  const { holders } = snapshot;
  const top10All = listedShare(holders, 10, { excludeLabelled: false });
  const top10Unlabelled = listedShare(holders, 10, { excludeLabelled: true });
  const creators = creatorHoldings(holders);

  return (
    <div className="space-y-4">
      <ConcentrationWarning share={top10Unlabelled} />
      {creators.length > 0 ? (
        <p className="text-sm text-zinc-300">
          Dev wallet:{" "}
          {creators.map((c, i) => (
            <span key={c.address}>
              {i > 0 ? ", " : ""}
              <Wallet address={c.address} /> holds {formatShare(c.percent, 2)}
            </span>
          ))}{" "}
          <span className="text-xs text-zinc-400">(labelled as the creator by the source)</span>
        </p>
      ) : (
        <p className="text-xs text-zinc-400">
          The source labels no creator wallet among the listed holders, so the dev wallet&apos;s
          share isn&apos;t shown.
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Cell label="Holders" value={formatCount(snapshot.count)} />
        <Cell
          label="Top 10 share (source figure)"
          value={formatShare(snapshot.top10Percent, 2)}
          note="As reported by the source"
        />
        <Cell
          label="Largest 10 listed wallets"
          value={formatShare(top10All, 2)}
          note="Calculated: sum of the first 10 rows below"
        />
        <Cell
          label="Largest 10 without a label"
          value={formatShare(top10Unlabelled, 2)}
          note="Calculated: first 10 listed wallets the source does not label"
        />
      </dl>

      {holders.length === 0 ? (
        <p className="border-ink-800 bg-ink-900/60 rounded-xl border p-4 text-sm text-zinc-400">
          The data source returned no wallets for this token.
        </p>
      ) : (
        <table className="w-full text-left text-sm">
          <caption className="sr-only">
            Largest wallets by share of total supply, largest first
          </caption>
          <thead className="text-xs text-zinc-400">
            <tr>
              <th scope="col" className="py-2 pr-2">
                #
              </th>
              <th scope="col" className="px-2 py-2">
                Wallet
              </th>
              <th scope="col" className="px-2 py-2 text-right">
                Share of supply
              </th>
              <th scope="col" className="hidden px-2 py-2 text-right md:table-cell">
                Tokens
              </th>
            </tr>
          </thead>
          <tbody className="divide-ink-800 divide-y">
            {holders.map((h, i) => (
              <tr key={h.address}>
                <td className="py-2 pr-2 text-zinc-400 tabular-nums">{i + 1}</td>
                <td className="px-2 py-2">
                  <Wallet address={h.address} />
                  {h.label ? (
                    <span className="border-ink-700 ml-2 rounded border px-1.5 py-0.5 text-xs text-zinc-300">
                      {h.label}
                    </span>
                  ) : null}
                </td>
                <td className="w-28 px-2 py-2 text-right tabular-nums md:w-40">
                  {formatShare(h.percent, 2)}
                  <ShareBar percent={h.percent} />
                </td>
                <td className="hidden px-2 py-2 text-right tabular-nums md:table-cell">
                  {formatCount(h.amount)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="text-muted space-y-1 text-xs">
        <p>
          Showing the source&apos;s largest {holders.length} wallets (it lists at most 50) of{" "}
          {snapshot.count === null
            ? "an unreported number of holders"
            : `${formatCount(snapshot.count)} holders`}
          . Shares are percentages of total supply. Labels (Pool, Vault, Burn, Locker, Creator, …)
          are the source&apos;s own; a labelled wallet is not necessarily a person.
        </p>
        <p>
          The source&apos;s top-10 figure does not always equal the first ten rows. On some tokens
          we checked it equals the first ten rows without a label; on others it matches neither
          reading. Why is not documented. The two calculated figures show both readings from the
          listed rows. Concentration is information, not a verdict or advice.
        </p>
        <p>Wallet links open {EXPLORER_NAME}, a third-party site.</p>
      </div>
      {age}
    </div>
  );
}
