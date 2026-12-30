import { connection } from "next/server";
import { protectedGet } from "@/server/security/api";
import { solanaClaimable } from "@/server/solana/actions";
import { solanaEnv } from "@/server/solana/env";
import { outcomeResponse, unavailable } from "@/server/solana/http";

/** SOL fees a wallet can claim now (?wallet=base58). Read only. */
export const GET = protectedGet(
  async (request) => {
    await connection();
    try {
      return outcomeResponse(
        await solanaClaimable(solanaEnv(), new URL(request.url).searchParams.get("wallet")),
      );
    } catch {
      return unavailable();
    }
  },
  { limit: 30, windowMs: 60_000 },
);
