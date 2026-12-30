import { notFound } from "next/navigation";
import { PosterHeader } from "@/components/lineup/poster-header";
import { SolanaSetupPanel } from "@/components/solana/solana-setup-panel";
import { PageRateLimited } from "@/components/token/load-error";
import { guardPage } from "@/server/security/page-guard";
import { solanaSetupOpen } from "@/server/solana/page-state";

export const metadata = { title: "Solana setup", robots: { index: false } };

/** The owner's Solana setup. Only there while Solana is on and a fee level has no template yet. */
export default async function SolanaSetupPage() {
  const guard = await guardPage();
  if (!guard.allowed) {
    return (
      <PageRateLimited retryAfterSeconds={guard.retryAfterSeconds} retryHref="/solana-setup" />
    );
  }
  if (!solanaSetupOpen()) notFound();
  return (
    <div className="space-y-6">
      <PosterHeader kicker="One time, owner only" title="Open the Solana door">
        <p>
          Bodycount AI&apos;s Solana fee wallet creates the launch templates on Meteora, one for
          each trading fee a launcher can pick (1% to 5%, fixed from the first trade): 1 billion
          coins, 25 SOL start, graduation at 420 SOL with locked liquidity, and trading fees split
          80% to each creator and 20% to that wallet. Your wallet asks you once for each
          transaction. Only the fee wallet in the site&apos;s settings can do it.
        </p>
      </PosterHeader>
      <SolanaSetupPanel />
    </div>
  );
}
