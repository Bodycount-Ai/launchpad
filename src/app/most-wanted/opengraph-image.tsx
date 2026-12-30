import { SHARE_CARD_SIZE } from "@/lib/share-card";
import { BrandCard, MostWantedCard } from "@/server/og/cards";
import { renderCard } from "@/server/og/render";
import { currentTimeMs } from "@/server/pages/clock";
import { loadMostWanted } from "@/server/pages/most-wanted";
import { guardPage } from "@/server/security/page-guard";

export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";
export const alt = "This week's Most Wanted on Bodycount AI: the top three coins by body count";

/**
 * Most Wanted's share card: the week's top three in a police lineup, from the same ranking the
 * page shows. Draws the brand card when the ranking can't be read right now.
 */
export default async function Image() {
  const guard = await guardPage();
  if (!guard.allowed) return renderCard(<BrandCard />);
  const result = await loadMostWanted(guard.access, currentTimeMs());
  if (!result.ok) return renderCard(<BrandCard />);
  return renderCard(
    <MostWantedCard
      entries={result.value.rows.slice(0, 3).map(({ token, holders }) => ({
        symbol: token.symbol,
        name: token.name,
        holders,
      }))}
    />,
  );
}
