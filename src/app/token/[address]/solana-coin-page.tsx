import Link from "next/link";
import { CoinPicture, TallyIcon, VelvetRope } from "@/components/lineup/poster";
import { NOPE_EDGE, SMASH_EDGE, tickerSize } from "@/components/lineup/poster-style";
import { SolStamp } from "@/components/solana/sol-stamp";
import { Unavailable } from "@/components/token/unavailable";
import { formatCount, formatUsd } from "@/lib/format";
import {
  SOLANA_EXPLORER_NAME,
  SOLANA_TRADE_SITE_NAME,
  solanaBuyUrl,
  solanaExplorerTokenUrl,
  solanaSellUrl,
} from "@/lib/solana";
import { describeExternalUrl } from "@/lib/safe-url";
import type { SolanaRow } from "@/server/pages/solana";
import type { SolanaCoinLinks } from "@/server/solana/media";

const LINK = { target: "_blank", rel: "noopener noreferrer" } as const;
const SOCIAL = { target: "_blank", rel: "noopener noreferrer nofollow" } as const;

const SOCIAL_LABELS: [keyof SolanaCoinLinks, string][] = [
  ["website", "Website"],
  ["x", "X"],
  ["telegram", "Telegram"],
  ["github", "GitHub"],
];

/** The creator's links. They are the creator's, unchecked: the host is always shown. */
function Socials({ links }: { links: SolanaCoinLinks | null }) {
  const items = SOCIAL_LABELS.flatMap(([key, label]) => {
    const info = describeExternalUrl(links?.[key]);
    return info ? [{ key, label, info }] : [];
  });
  if (items.length === 0) return null;
  return (
    <div className="space-y-2">
      <p className="text-xs font-bold tracking-[0.2em] uppercase">Socials</p>
      <ul className="flex flex-wrap gap-2">
        {items.map(({ key, label, info }) => (
          <li key={key}>
            <a
              href={info.href}
              {...SOCIAL}
              className="bg-ink-950 inline-flex items-baseline gap-1.5 rounded-full px-3 py-1.5 text-sm text-zinc-50 hover:underline"
            >
              <span className="font-bold">{label}</span>
              <span className="text-xs text-zinc-300">
                {info.hostname}
                {info.isPunycode ? " (unusual letters)" : ""}
              </span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="text-ink-950 text-xs font-semibold">Links set by the creator.</p>
    </div>
  );
}

function short(a: string) {
  return `${a.slice(0, 4)}…${a.slice(-4)}`;
}

/** A Bodycount coin on Solana, read from Solana: body count, market cap and the road to graduation. */
export function SolanaCoinPage({
  coin,
  links = null,
}: {
  coin: SolanaRow;
  links?: SolanaCoinLinks | null;
}) {
  const buy = solanaBuyUrl(coin.mint);
  const sell = solanaSellUrl(coin.mint);
  const explorer = solanaExplorerTokenUrl(coin.mint);
  const progress = Math.max(0, Math.min(100, coin.progressPercent));
  return (
    <div className="space-y-6">
      <header className="bg-accent text-ink-950 -mx-4 -mt-6 space-y-5 px-4 pt-4 pb-6 sm:-mt-8 md:mx-0 md:mt-0 md:rounded-3xl md:p-6">
        <div className="flex items-start justify-between gap-3">
          <Link
            href="/solana"
            prefetch={false}
            className="font-display text-xl tracking-wide uppercase hover:underline"
          >
            ← Solana lineup
          </Link>
          <div className="bg-ink-950 rounded-xl border-2 border-zinc-50 px-3 py-1.5 text-right shadow-[4px_4px_0_0_#15100f]">
            <p className="text-[10px] font-bold tracking-[0.2em] text-zinc-300 uppercase">
              Body count
            </p>
            <p className="font-display text-pop flex items-center justify-end gap-1.5 text-3xl leading-none">
              <TallyIcon className="h-6 w-6 text-zinc-50" />
              {coin.holders === null ? "—" : formatCount(coin.holders)}
              <span className="sr-only"> bodies</span>
            </p>
          </div>
        </div>

        <div className="relative mx-auto max-w-[19rem] pb-6">
          <CoinPicture symbol={coin.symbol} imageUrl={coin.imageUrl} />
          <VelvetRope />
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <h1 className="min-w-0">
            <span className="flex items-center gap-2 truncate text-sm font-bold">
              <SolStamp />
              <span className="truncate">{coin.name}</span>
            </span>{" "}
            <span
              className={`font-display block truncate leading-none tracking-tight uppercase ${tickerSize(coin.symbol)}`}
            >
              {coin.symbol}
            </span>
          </h1>
          <div className="text-right">
            <p className="font-display text-4xl leading-none tabular-nums">
              {coin.marketCapUsd === null ? <Unavailable /> : formatUsd(coin.marketCapUsd)}
            </p>
            <p className="mt-1 text-sm font-bold">market cap</p>
          </div>
        </div>

        {buy && sell ? (
          <div className="space-y-2">
            <div className="grid grid-cols-[2fr_3fr] gap-3">
              <a
                href={sell}
                {...LINK}
                className={`font-display text-ink-950 bg-zinc-50 py-3.5 text-center text-2xl tracking-wide uppercase active:translate-y-0.5 ${NOPE_EDGE}`}
              >
                Ghost it
                <span className="sr-only">
                  : sell {coin.symbol} on {SOLANA_TRADE_SITE_NAME} (opens in a new tab)
                </span>
              </a>
              <a
                href={buy}
                {...LINK}
                className={`font-display bg-ink-950 py-3.5 text-center text-2xl tracking-wide text-zinc-50 uppercase active:translate-y-0.5 ${SMASH_EDGE}`}
              >
                Smash →
                <span className="sr-only">
                  : buy {coin.symbol} on {SOLANA_TRADE_SITE_NAME} (opens in a new tab)
                </span>
              </a>
            </div>
            <p className="text-ink-950 text-xs font-semibold">
              Both open {SOLANA_TRADE_SITE_NAME} in a new tab, where your own Solana wallet buys or
              sells.
            </p>
          </div>
        ) : null}

        <div className="bg-ink-950 space-y-3 rounded-2xl p-4 text-zinc-100">
          <p className="text-xs font-bold tracking-[0.2em] text-zinc-300 uppercase">
            {coin.graduated ? "Graduated" : "Road to graduation"}
          </p>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(progress)}
            aria-label="Progress to graduation"
            className="bg-ink-800 h-3 overflow-hidden rounded-full"
          >
            <div className={`bg-pop h-full ${progressWidth(progress)}`} />
          </div>
          <p className="text-sm">
            {coin.graduated
              ? "This coin filled its launch curve and moved into a Meteora pool. Its liquidity is locked for good."
              : `${Math.floor(progress)}% of the way. At a 420 SOL market cap it graduates into a Meteora pool with its liquidity locked for good.`}
          </p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-zinc-400">Market cap</dt>
              <dd className="font-semibold tabular-nums">
                {coin.marketCapSol === null ? "Unavailable" : `${coin.marketCapSol.toFixed(1)} SOL`}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-400">Holders</dt>
              <dd className="font-semibold tabular-nums">{formatCount(coin.holders)}</dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-400">Tax</dt>
              <dd className="font-semibold">None</dd>
            </div>
            <div>
              <dt className="text-xs text-zinc-400">Launched</dt>
              <dd className="font-semibold">
                {coin.launchedAt
                  ? new Date(coin.launchedAt * 1000).toISOString().slice(0, 10)
                  : "Unknown"}
              </dd>
            </div>
          </dl>
          <p className="text-xs text-zinc-400">
            Read from Solana within the last minute. Trades on the launch curve pay a fixed{" "}
            {coin.feePercent === null ? "" : `${coin.feePercent}% `}fee the creator picked, the same
            from the first trade; Meteora keeps 20% of it, and the rest is split 80% to the creator
            and 20% to Bodycount AI. After graduation the coin trades at its pool&apos;s 1% fee.
          </p>
        </div>

        <Socials links={links} />

        <div className="space-y-1 text-xs font-medium">
          <p>Created by {short(coin.creator)} on Bodycount AI</p>
          <p className="flex flex-wrap items-center gap-x-2">
            <span className="font-mono break-all">{coin.mint}</span>
            {explorer ? (
              <a href={explorer} {...LINK} className="font-bold underline">
                {SOLANA_EXPLORER_NAME}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : null}
          </p>
        </div>
      </header>
    </div>
  );
}

/** Tailwind width steps for the progress bar (the CSP blocks inline style). */
function progressWidth(p: number): string {
  const steps = [
    "w-0",
    "w-[5%]",
    "w-[10%]",
    "w-[20%]",
    "w-[30%]",
    "w-[40%]",
    "w-[50%]",
    "w-[60%]",
    "w-[70%]",
    "w-[80%]",
    "w-[90%]",
    "w-full",
  ];
  if (p >= 100) return "w-full";
  if (p <= 0) return "w-0";
  if (p < 5) return "w-[5%]";
  return steps[Math.min(10, Math.floor(p / 10) + 1)]!;
}
