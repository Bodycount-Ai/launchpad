import { connection } from "next/server";
import { normalizeAddress } from "@/lib/validation";
import { protectedGet } from "@/server/security/api";
import { getBuyMode, getClaimableEth } from "@/server/trade";

/**
 * ETH the Clanker v5 fee escrow holds for an address right now (?address=0x..), read from Base
 * (agreeing endpoints, pinned block). This is what a claim would pay out.
 *   200 { data: { wei, block, claimEnabled } }   400 invalid_request   503 unverifiable
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const address = normalizeAddress(new URL(request.url).searchParams.get("address"));
    if (!address)
      return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
    const read = await getClaimableEth(address);
    if (read.status !== "read") {
      return Response.json(
        { error: "unverifiable", reason: read.reason, retryAfter: 5 },
        { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } },
      );
    }
    return Response.json(
      {
        data: {
          wei: read.value.toString(),
          block: read.block,
          claimEnabled: getBuyMode() !== null,
        },
        fetchedAt: new Date().toISOString(),
      },
      { headers: NO_STORE },
    );
  },
  { limit: 30, windowMs: 60_000 },
);

const NO_STORE = { "Cache-Control": "no-store" };
