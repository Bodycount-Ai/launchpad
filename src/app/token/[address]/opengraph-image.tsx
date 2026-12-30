import { SHARE_CARD_SIZE } from "@/lib/share-card";
import { formatUsd, UNAVAILABLE } from "@/lib/format";
import { BrandCard, CoinCard } from "@/server/og/cards";
import { renderCard } from "@/server/og/render";
import { normalizeAddress } from "@/lib/validation";
import { loadNewToken } from "@/server/pages/new-token";
import { loadTokenDetail } from "@/server/pages/token-detail";
import { guardPage } from "@/server/security/page-guard";
import { isSolanaAddress } from "@/lib/solana";
import { loadSolanaCoinPage } from "@/server/pages/solana";

export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";
export const alt = "This coin's body count on Bodycount AI";

/**
 * The coin's share card: the door clicker with its live body count. Passes the page guard like the
 * page itself. A coin Clanker doesn't list yet is drawn from Base with no count; when nothing can be
 * read (limited, not a coin, source down) it draws the brand card, so a link never shows a broken
 * picture.
 */
export default async function Image({ params }: { params: Promise<{ address: string }> }) {
  const guard = await guardPage();
  if (!guard.allowed) return renderCard(<BrandCard />);
  const { address } = await params;
  if (isSolanaAddress(address)) {
    // A Bodycount coin on Solana: the same door clicker, with its count read from Solana.
    const sol = await loadSolanaCoinPage(guard.access, address);
    if (sol.kind !== "ready") return renderCard(<BrandCard />);
    const c = sol.coin;
    const solCap = formatUsd(c.marketCapUsd);
    return renderCard(
      <CoinCard
        symbol={c.symbol}
        name={c.name}
        holders={c.holders}
        marketCap={solCap === UNAVAILABLE ? null : solCap}
        chainLabel="Solana"
      />,
    );
  }
  const detail = await loadTokenDetail(guard.access, address);
  if (!detail.ok) {
    // A coin minutes old may not be on Clanker's list yet (as when an alert bot shares it right after
    // launch). Like the page, fall back to what Base itself says, with no body count yet.
    const valid = detail.code === "not_found" ? normalizeAddress(address) : null;
    const fresh = valid ? await loadNewToken(guard.access, valid) : null;
    if (fresh?.kind !== "on_chain") return renderCard(<BrandCard />);
    return renderCard(
      <CoinCard
        symbol={fresh.symbol ?? ""}
        name={fresh.name ?? ""}
        holders={null}
        marketCap={null}
      />,
    );
  }
  const { token, market } = detail;
  const cap = formatUsd(market?.marketCapUsd);
  return renderCard(
    <CoinCard
      symbol={token.symbol}
      name={token.name}
      holders={market?.holders ?? null}
      marketCap={cap === UNAVAILABLE ? null : cap}
    />,
  );
}
