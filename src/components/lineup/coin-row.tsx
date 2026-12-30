import Link from "next/link";
import type { ReactNode } from "react";
import { TaxBadge } from "@/components/token/tax-badge";
import { TokenAvatar } from "@/components/token/token-avatar";
import { formatCount } from "@/lib/format";
import { TAX_NOTE } from "@/lib/site";
import type { Token } from "@/server/providers/types";
import { SolStamp } from "@/components/solana/sol-stamp";

/** The small lipstick swipe that marks a coin launched on Bodycount. */
export function LaunchedHereMark() {
  return (
    <svg viewBox="0 0 16 8" aria-hidden="true" className="h-2.5 w-5 shrink-0 -rotate-12">
      <path d="M0,3 Q8,-1 16,0 Q9,5 1,7 Z" className="fill-pop" />
    </svg>
  );
}

export function warningsText(warnings: string[] | null): string {
  if (warnings === null) return "Warnings unavailable";
  if (warnings.length === 0) return "No warning tags";
  return `${warnings.length} warning tag${warnings.length === 1 ? "" : "s"}: ${warnings.join(", ")}`;
}

/**
 * One coin as a poster strip: optional rank, picture, name in display type, ticker, tax and
 * warnings, and its body count on the right. Used by Most Wanted and Launched here.
 */
export function CoinRow({
  token,
  holders,
  rank,
  top = false,
  launchedHere = false,
  extra,
  chain = "base",
}: {
  token: Pick<Token, "address" | "name" | "symbol" | "imageUrl" | "tax" | "warnings">;
  holders: number | null;
  rank?: number;
  top?: boolean;
  launchedHere?: boolean;
  extra?: ReactNode;
  /** Solana coins show a SOL stamp and no tax or warning line (they have neither). */
  chain?: "base" | "solana";
}) {
  const counted = typeof holders === "number";
  return (
    <Link
      href={`/token/${token.address}`}
      prefetch={false}
      className={`flex items-center gap-3 rounded-2xl border p-3 hover:brightness-110 ${
        top ? "bg-accent border-accent" : "bg-ink-900 border-ink-800"
      }`}
    >
      {rank !== undefined ? (
        <span
          className={`font-display w-8 shrink-0 text-center text-3xl ${
            top ? "text-ink-950" : "text-zinc-400"
          }`}
        >
          {rank}
        </span>
      ) : null}
      <TokenAvatar symbol={token.symbol} imageUrl={token.imageUrl} />
      <span className="min-w-0 flex-1">
        <span className="font-display block truncate text-xl tracking-wide text-zinc-50 uppercase">
          {token.name}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-zinc-300">
          {chain === "solana" ? <SolStamp /> : null}
          <span className="truncate">{token.symbol}</span>
          {launchedHere ? (
            <>
              <LaunchedHereMark />
              <span className="sr-only">Launched on Bodycount</span>
            </>
          ) : null}
        </span>
        {chain === "solana" ? (
          <span className="block truncate text-[11px] text-zinc-400">
            Solana · no tax · launched on Bodycount AI
          </span>
        ) : (
          <span title={TAX_NOTE} className="block truncate text-[11px] text-zinc-400">
            <TaxBadge tax={token.tax} /> · {warningsText(token.warnings)}
          </span>
        )}
        {extra ? <span className="block truncate text-[11px] text-zinc-300">{extra}</span> : null}
      </span>
      <span className="shrink-0 text-right">
        <span className="font-display block text-3xl leading-none text-zinc-50">
          {counted ? formatCount(holders) : "New"}
        </span>
        <span className="text-[11px] font-semibold tracking-wider text-zinc-300 uppercase">
          {counted ? "bodies" : "no count yet"}
        </span>
      </span>
    </Link>
  );
}
