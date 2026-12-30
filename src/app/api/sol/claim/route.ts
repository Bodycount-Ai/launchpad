import { connection } from "next/server";
import { protectedPost } from "@/server/security/api";
import { prepareSolanaClaim } from "@/server/solana/actions";
import { solanaEnv } from "@/server/solana/env";
import { latestLifetime, outcomeResponse, unavailable } from "@/server/solana/http";

/**
 * A fee claim for the wallet's own side of one pool, paid to that same wallet, for it to sign.
 * POST {"wallet": base58, "pool": base58, "role": "creator" | "platform"}.
 */
export const POST = protectedPost(
  async (_request, body) => {
    await connection();
    const b = body as { wallet?: unknown; pool?: unknown; role?: unknown };
    try {
      return outcomeResponse(
        await prepareSolanaClaim(solanaEnv(), latestLifetime, {
          wallet: b.wallet,
          pool: b.pool,
          role: b.role,
        }),
      );
    } catch {
      return unavailable();
    }
  },
  { limit: 20, windowMs: 10 * 60_000 },
);
