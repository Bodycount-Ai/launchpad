import { Lineup, type LineupCoin } from "@/components/lineup/lineup";
import { DEFAULT_QUERY, loadDiscover } from "@/server/pages/discover";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The Lineup's data: the first page of Clanker's trending list, the same request the list below it
 * makes (the provider caches it, so it is asked for once). Only the fields the Lineup shows are
 * passed to the browser.
 */
export async function LineupSection({ access }: { access: PageAccess }) {
  const result = await loadDiscover(access, DEFAULT_QUERY);
  if (!result.ok) return null;
  // The Lineup itself shows the tax with TAX_NOTE (lineup.tsx); this only passes the fields on.
  const coins: LineupCoin[] = result.data.rows.map(({ token }) => {
    const { address, name, symbol, imageUrl, market, tax, warnings } = token;
    return {
      address,
      name,
      symbol,
      imageUrl,
      holders: market?.holders ?? null,
      marketCapUsd: market?.marketCapUsd ?? null,
      change24hPercent: market?.priceChange24hPercent ?? null,
      tax,
      warnings,
    };
  });
  return <Lineup coins={coins} />;
}
