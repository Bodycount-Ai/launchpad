import { connection } from "next/server";
import { errorResponse } from "@/server/api/respond";
import { parsePrepareBuyRequest } from "@/server/api/query";
import { protectedGet } from "@/server/security/api";
import { prepareTradeBuy, senderIsAllowed } from "@/server/trade";

/**
 * A buy for the person's wallet to send, on a local fork of Base only (Phase 4.5b PR A). Bodycount
 * has no buying: with the Base mainnet switch on, this answers 404 (getSwapMode in @/server/trade). It runs a
 * fresh quote and simulation with the D2 send rules (slippage at most 3%, deadline 60 seconds after
 * the simulated block, valid for 15 seconds) and returns the verified transaction. The server signs
 * nothing and sends nothing; the browser checks the answer again and asks the wallet.
 *   200 { data: { status: "prepared" | "refused" | "unsupported", ... }, fetchedAt }
 *   400 { error: "invalid_request" }
 *   404 { error: "not_found" }       (not on a local fork: Bodycount prepares no buys on Base)
 *   503 { error: "unverifiable", reason, retryAfter }   (treat as "do not buy")
 * GET only (no state changes on the server), `no-store`, same rate limit as the simulation.
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const target = parsePrepareBuyRequest(request);
    if (!target.ok) return noStore(errorResponse("invalid_request"));
    const { token, amountIn, slippageBps, sender } = target.value;
    if (!senderIsAllowed(sender, token)) return noStore(errorResponse("invalid_request"));
    const result = await prepareTradeBuy(token, amountIn, slippageBps, sender);
    if (result === null) return noStore(errorResponse("not_found"));
    if (result.status === "unverifiable") {
      const retryAfter = result.reason === "busy" ? 2 : 5;
      return noStore(
        Response.json(
          { error: "unverifiable", reason: result.reason, retryAfter },
          { status: 503, headers: { "Retry-After": String(retryAfter) } },
        ),
      );
    }
    return noStore(Response.json({ data: result, fetchedAt: new Date().toISOString() }));
  },
  { limit: 6, windowMs: 60_000 },
);

function noStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}
