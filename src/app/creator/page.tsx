import Link from "next/link";
import { Suspense } from "react";
import { PosterHeader } from "@/components/lineup/poster-header";
import { ClaimPanel } from "@/components/creator/claim-panel";
import { CreatorLookup } from "@/components/creator/creator-lookup";
import { ErrorPanel } from "@/components/token/error-panel";
import { LoadError, PageRateLimited } from "@/components/token/load-error";
import { TaxBadge } from "@/components/token/tax-badge";
import { TaxNote } from "@/components/token/tax-note";
import { TokenAvatar } from "@/components/token/token-avatar";
import { WarningTags } from "@/components/token/warning-tags";
import { WarningsNote } from "@/components/token/warnings-note";
import { formatUsd, shortAddress } from "@/lib/format";
import { normalizeAddress, parseBoundedInt } from "@/lib/validation";
import { CREATOR_PAGE_SIZE, MAX_CREATOR_OFFSET, loadCreatorTokens } from "@/server/pages/creator";
import type { PageAccess } from "@/server/security/page-guard";
import { guardPage } from "@/server/security/page-guard";
import { getBuyMode } from "@/server/trade";
import { CREATOR_SHARE_PERCENT } from "@/lib/launch/pinned";
import { SolanaClaimPanel } from "@/components/solana/solana-claim-panel";
import { solanaPageState } from "@/server/solana/page-state";

export const metadata = { title: "Your cut" };

const MAX_PAGE = MAX_CREATOR_OFFSET / CREATOR_PAGE_SIZE + 1;

export default async function CreatorPage({ searchParams }: PageProps<"/creator">) {
  const guard = await guardPage();
  const params = await searchParams;
  if (!guard.allowed) {
    return <PageRateLimited retryAfterSeconds={guard.retryAfterSeconds} retryHref="/creator" />;
  }
  const keys = Object.keys(params);
  const rawAddress = typeof params.address === "string" ? params.address : undefined;
  const rawPage = typeof params.page === "string" ? params.page : undefined;
  const address = rawAddress === undefined ? null : normalizeAddress(rawAddress);
  const page = rawPage === undefined ? 1 : parseBoundedInt(rawPage, 1, MAX_PAGE);
  if (
    keys.some((k) => k !== "address" && k !== "page") ||
    (rawAddress !== undefined && !address) ||
    page === null ||
    (rawPage !== undefined && !address)
  ) {
    return (
      <ErrorPanel title="That page address is not valid">
        <Link href="/creator" prefetch={false} className="underline">
          Reset
        </Link>
      </ErrorPanel>
    );
  }
  const mode = getBuyMode();
  return (
    <div className="space-y-8">
      <PosterHeader kicker="Get paid every time it gets smashed" title="Your cut">
        <p>
          Coins launched through Clanker pay their creator a share of every trade&apos;s tax. Coins
          dropped on Bodycount pay you {CREATOR_SHARE_PERCENT}%. The fees wait in Clanker&apos;s fee
          escrow on Base until you claim them, and one claim pays out the ETH from all your Clanker
          v5 coins at once.
        </p>
      </PosterHeader>
      <ClaimPanel mode={mode ? { network: mode.network, chainId: mode.chainId } : null} />
      {solanaPageState() === "ready" || solanaPageState() === "ready_no_storage" ? (
        <SolanaClaimPanel />
      ) : null}
      <section className="space-y-4" aria-labelledby="creator-tokens">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2
            id="creator-tokens"
            className="font-display text-3xl leading-none tracking-wide text-zinc-50 uppercase"
          >
            Tokens launched by {address ? shortAddress(address) : "a wallet"}
          </h2>
          <CreatorLookup current={address} />
        </div>
        {address ? (
          <Suspense fallback={<p className="text-sm text-zinc-400">Loading the token list…</p>}>
            <CreatorTokenList access={guard.access} address={address} page={page} />
          </Suspense>
        ) : (
          <p className="text-sm text-zinc-400">
            Connect your wallet and choose Show my tokens, or paste any creator&apos;s address.
          </p>
        )}
      </section>
    </div>
  );
}

async function CreatorTokenList({
  access,
  address,
  page,
}: {
  access: PageAccess;
  address: string;
  page: number;
}) {
  const offset = (page - 1) * CREATOR_PAGE_SIZE;
  const result = await loadCreatorTokens(access, address, offset);
  const here = `/creator?address=${address}${page > 1 ? `&page=${page}` : ""}`;
  if (!result.ok) return <LoadError code={result.code} retryHref={here} />;
  const { tokens, notShown, lookupFailed, hasMore, stale } = result;
  return (
    <div className="space-y-3">
      <p className="text-xs text-zinc-400">
        From Clanker&apos;s list of tokens created by this wallet, newest first. Each one is matched
        to Clanker&apos;s Base token list before it is shown.
        {stale ? " Some of this list is from a few minutes ago because the source is failing." : ""}
      </p>
      {tokens.length === 0 ? (
        <p className="text-sm text-zinc-300">
          {page === 1 && notShown === 0
            ? "Clanker lists no tokens created by this wallet."
            : "No Base tokens on this page of the list."}
        </p>
      ) : (
        <ul className="space-y-2">
          {tokens.map((t) => (
            <li
              key={t.address}
              className="bg-ink-900 border-ink-800 flex flex-wrap items-center gap-3 rounded-2xl border p-3"
            >
              <TokenAvatar address={t.address} symbol={t.symbol} imageUrl={t.imageUrl} />
              <div className="min-w-0 flex-1">
                <Link
                  href={`/token/${t.address}`}
                  prefetch={false}
                  className="font-display text-xl tracking-wide text-zinc-50 uppercase hover:underline"
                >
                  {t.name}{" "}
                  <span className="font-sans text-xs tracking-normal text-zinc-300 normal-case">
                    ${t.symbol}
                  </span>
                </Link>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <TaxBadge tax={t.tax} />
                  <WarningTags warnings={t.warnings} />
                </div>
              </div>
              <div className="text-right text-xs text-zinc-400">
                <div>Market cap {formatUsd(t.market?.marketCapUsd)}</div>
                <div>24h volume {formatUsd(t.market?.volume24hUsd)}</div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {notShown > 0 ? (
        <p className="text-xs text-zinc-400">
          {notShown} more on this page {notShown === 1 ? "is" : "are"} not shown:{" "}
          {lookupFailed
            ? "some could not be looked up just now, and the rest are not on Base."
            : "they are not listed on Base."}
        </p>
      ) : null}
      <div className="flex gap-4 text-sm">
        {page > 1 ? (
          <Link
            href={`/creator?address=${address}${page > 2 ? `&page=${page - 1}` : ""}`}
            prefetch={false}
            className="underline"
          >
            Newer
          </Link>
        ) : null}
        {hasMore && page < MAX_PAGE ? (
          <Link
            href={`/creator?address=${address}&page=${page + 1}`}
            prefetch={false}
            className="underline"
          >
            Older
          </Link>
        ) : null}
      </div>
      <TaxNote />
      <WarningsNote />
    </div>
  );
}
