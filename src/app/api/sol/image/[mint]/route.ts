import { connection } from "next/server";
import type { Address } from "@solana/kit";
import { isSolanaAddress } from "@/lib/solana";
import { protectedGet } from "@/server/security/api";
import { solanaEnv } from "@/server/solana/env";
import { solanaCoinPicture } from "@/server/solana/media";
import { loadSolanaCoin } from "@/server/solana/service";
import { solanaCoinStore } from "@/server/solana/storage";

/** A Bodycount Solana coin's picture, served from this site. 404 for anything else. */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const mint = new URL(request.url).pathname.split("/").at(-1) ?? "";
    const env = solanaEnv();
    if (env.state !== "ready" || !isSolanaAddress(mint)) return new Response(null, { status: 404 });
    const coin = await loadSolanaCoin(
      env.rpc,
      env.templates.map((t) => t.address),
      mint as Address,
    );
    if (!coin.ok || !coin.value) return new Response(null, { status: 404 });
    const pic = await solanaCoinPicture(coin.value, solanaCoinStore());
    if (!pic) return new Response(null, { status: 404 });
    return new Response(new Blob([pic.bytes as BlobPart]), {
      headers: {
        "Content-Type": pic.type,
        "Cache-Control": "public, max-age=86400, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  },
  { limit: 240, windowMs: 60_000 },
);
