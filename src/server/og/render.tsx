import "server-only";

import { ImageResponse } from "next/og";
import type { ReactElement } from "react";
import { SHARE_CARD_SIZE } from "@/lib/share-card";
import { loadCardFonts } from "./fonts";

/**
 * Link previews read live numbers, so they may be cached for a few minutes only. Chats and feeds
 * that keep their own copy decide for themselves how long they show it.
 */
export const CARD_CACHE_CONTROL = "public, max-age=300, s-maxage=300, stale-while-revalidate=600";

/** Draws a share card as a 1200 x 630 PNG with the site's own fonts. */
export async function renderCard(card: ReactElement): Promise<ImageResponse> {
  return new ImageResponse(card, {
    ...SHARE_CARD_SIZE,
    fonts: await loadCardFonts(),
    headers: { "Cache-Control": CARD_CACHE_CONTROL },
  });
}
