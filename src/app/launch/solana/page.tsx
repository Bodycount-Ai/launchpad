import { notFound } from "next/navigation";
import { LaunchStudio } from "@/components/launch/launch-studio";
import { PosterHeader } from "@/components/lineup/poster-header";
import { ChainSwitch } from "@/components/solana/chain-switch";
import { PageRateLimited } from "@/components/token/load-error";
import { guardPage } from "@/server/security/page-guard";
import { solanaFeeLevelsPercent, solanaPageState } from "@/server/solana/page-state";

export const metadata = { title: "Drop one on Solana" };

export default async function SolanaLaunchPage() {
  const guard = await guardPage();
  if (!guard.allowed) {
    return (
      <PageRateLimited retryAfterSeconds={guard.retryAfterSeconds} retryHref="/launch/solana" />
    );
  }
  const state = solanaPageState();
  if (state === "off" || state === "misconfigured") notFound();
  return (
    <div className="space-y-6">
      <ChainSwitch current="solana" baseHref="/launch" solanaHref="/launch/solana" />
      <PosterHeader kicker="Fresh meat for the Solana lineup" title="Drop one on Solana">
        <p>
          Same game, other chain. Tell the AI helper your idea and it suggests a name, a ticker and
          a description, and draws a logo. Edit anything. Your Solana wallet signs one transaction
          and the coin goes live on Meteora&apos;s launch curve, with an optional first buy for you
          in the same transaction. You pick the trading fee, 1% to 5%, fixed from the first trade,
          and keep 80% of it after Meteora&apos;s share.
        </p>
        {state === "needs_setup" ? (
          <p className="font-semibold">
            Solana launches open as soon as Bodycount&apos;s one-time setup is done. You can draft
            your coin now.
          </p>
        ) : state === "ready_no_storage" ? (
          <p className="font-semibold">
            Solana launches are paused for a moment while picture storage is switched on.
          </p>
        ) : null}
        <ol className="font-display flex flex-wrap gap-2 text-sm tracking-wide text-zinc-50 uppercase">
          <li className="bg-ink-950 px-3 py-1">1 · Idea</li>
          <li className="bg-ink-950 px-3 py-1">2 · Make it yours</li>
          <li className="bg-ink-950 px-3 py-1">3 · Launch on Solana</li>
        </ol>
      </PosterHeader>
      <LaunchStudio mode={null} chain="solana" solanaFeeLevels={solanaFeeLevelsPercent()} />
    </div>
  );
}
