import { connection } from "next/server";
import { protectedPost } from "@/server/security/api";
import { prepareSolanaLaunch } from "@/server/solana/actions";
import { solanaEnv } from "@/server/solana/env";
import { latestLifetime, outcomeResponse, unavailable } from "@/server/solana/http";
import { solanaCoinStore } from "@/server/solana/storage";

/**
 * A new coin on Bodycount AI's Solana template, for the creator's own wallet to sign. Stores the
 * picture and metadata file first (they name the new mint), then builds the transaction.
 * POST {"creator": base58, "draft": {...}, "firstBuySol": number, "feeBps": 100-500}. The server signs only with the
 * coin's new one-time mint key and sends nothing.
 */
export const POST = protectedPost(
  async (_request, body) => {
    await connection();
    const b = body as {
      creator?: unknown;
      draft?: unknown;
      firstBuySol?: unknown;
      feeBps?: unknown;
    };
    try {
      return outcomeResponse(
        await prepareSolanaLaunch(solanaEnv(), solanaCoinStore(), latestLifetime, {
          creator: b.creator,
          draft: b.draft,
          firstBuySol: b.firstBuySol,
          feeBps: b.feeBps,
        }),
      );
    } catch {
      return unavailable();
    }
  },
  { limit: 10, windowMs: 10 * 60_000 },
);
