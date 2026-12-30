import { connection } from "next/server";
import type { Signature } from "@solana/kit";
import { isSolanaSignature } from "@/lib/solana";
import { protectedGet } from "@/server/security/api";
import { solanaEnv } from "@/server/solana/env";
import { NO_STORE, solanaTxStatus, unavailable } from "@/server/solana/http";

/** Where one sent Solana transaction stands (?signature=base58). Read only; nothing is resent. */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const env = solanaEnv();
    if (env.state === "off" || env.state === "misconfigured")
      return Response.json({ error: "solana_off" }, { status: 404, headers: NO_STORE });
    const sig = new URL(request.url).searchParams.get("signature");
    if (!isSolanaSignature(sig))
      return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
    try {
      return Response.json({ data: await solanaTxStatus(sig as Signature) }, { headers: NO_STORE });
    } catch {
      return unavailable();
    }
  },
  { limit: 60, windowMs: 60_000 },
);
