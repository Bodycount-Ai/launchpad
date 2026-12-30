import Link from "next/link";
import { Suspense } from "react";
import { PosterHeader } from "@/components/lineup/poster-header";
import { ErrorPanel } from "@/components/token/error-panel";
import { PageRateLimited } from "@/components/token/load-error";
import { guardPage } from "@/server/security/page-guard";
import { KNOWN_TOKEN_COUNT } from "@/server/pages/account";
import { AccountPanel } from "./account-panel";

export const metadata = { title: "Your balances" };

export default async function AccountPage({ searchParams }: PageProps<"/account">) {
  // One limiter check per incoming page request, before anything can reach the provider.
  const guard = await guardPage();
  const params = await searchParams;
  if (!guard.allowed) {
    return <PageRateLimited retryAfterSeconds={guard.retryAfterSeconds} retryHref="/account" />;
  }
  // The page takes no parameters: anything else is refused rather than ignored.
  if (Object.keys(params).length > 0) {
    return (
      <ErrorPanel title="That page address is not valid">
        <Link href="/account" prefetch={false} className="underline">
          Reset
        </Link>
      </ErrorPanel>
    );
  }
  return (
    <div className="space-y-6">
      <PosterHeader kicker="Who's in your wallet" title="Your balances">
        <p>
          Read-only, through your wallet&apos;s own connection to Base. Bodycount cannot verify the
          figures, and nothing about your wallet is sent to our servers.
        </p>
        <p className="border-ink-950 border-l-4 pl-3">
          <strong className="font-semibold text-zinc-50">This is not your full portfolio.</strong>{" "}
          It checks only your ETH and the {KNOWN_TOKEN_COUNT} tokens Bodycount lists with the
          highest 24h volume right now. A token missing here does not mean you do not hold it. No
          USD values are shown.
        </p>
      </PosterHeader>
      <Suspense fallback={<p className="text-sm text-zinc-400">Loading the token list…</p>}>
        <AccountPanel access={guard.access} />
      </Suspense>
    </div>
  );
}
