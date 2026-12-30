import { connection } from "next/server";
import { protectedPost } from "@/server/security/api";
import { prepareSolanaSetup } from "@/server/solana/actions";
import { solanaEnv } from "@/server/solana/env";
import { latestLifetime, outcomeResponse, unavailable } from "@/server/solana/http";

/**
 * The owner's Solana setup: one launch template per missing fee level, as transactions for the
 * owner's own wallet (SOLANA_FEE_WALLET) to sign, one transaction per call. Refused for any other
 * wallet and once every level exists. POST {"wallet": base58, "made": [feeBps, ...]}.
 * 200 { data: { transaction: { transaction, lastValidBlockHeight, templates }, remaining } }
 */
export const POST = protectedPost(
  async (_request, body) => {
    await connection();
    try {
      return outcomeResponse(
        await prepareSolanaSetup(
          solanaEnv(),
          latestLifetime,
          (body as { wallet?: unknown }).wallet,
          (body as { made?: unknown }).made ?? [],
        ),
      );
    } catch {
      return unavailable();
    }
  },
  { limit: 15, windowMs: 10 * 60_000 },
);
