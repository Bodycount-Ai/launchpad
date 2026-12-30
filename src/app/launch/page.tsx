import { LaunchStudio } from "@/components/launch/launch-studio";
import { PageRateLimited } from "@/components/token/load-error";
import { guardPage } from "@/server/security/page-guard";
import { getBuyMode } from "@/server/trade";
import { PosterHeader } from "@/components/lineup/poster-header";
import { ChainSwitch } from "@/components/solana/chain-switch";
import { solanaPageState } from "@/server/solana/page-state";

export const metadata = { title: "Drop one" };

export default async function LaunchPage() {
  const guard = await guardPage();
  if (!guard.allowed) {
    return <PageRateLimited retryAfterSeconds={guard.retryAfterSeconds} retryHref="/launch" />;
  }
  const mode = getBuyMode();
  const solana = solanaPageState();
  return (
    <div className="space-y-6">
      {solana !== "off" && solana !== "misconfigured" ? (
        <ChainSwitch current="base" baseHref="/launch" solanaHref="/launch/solana" />
      ) : null}
      <PosterHeader kicker="Fresh meat for the Lineup" title="Drop one">
        <p>
          Be everyone&apos;s first. Tell the AI helper your idea and it suggests a name, a ticker
          and a description, and draws a logo. Edit anything you like. Bodycount checks the launch
          transaction Clanker builds before your wallet sees it, and one confirmation in your wallet
          launches it on Base. You keep 80% of the trading fees it earns.
        </p>
        <ol className="font-display flex flex-wrap gap-2 text-sm tracking-wide text-zinc-50 uppercase">
          <li className="bg-ink-950 px-3 py-1">1 · Idea</li>
          <li className="bg-ink-950 px-3 py-1">2 · Make it yours</li>
          <li className="bg-ink-950 px-3 py-1">3 · Launch</li>
        </ol>
      </PosterHeader>
      <LaunchStudio mode={mode ? { network: mode.network, chainId: mode.chainId } : null} />
    </div>
  );
}
