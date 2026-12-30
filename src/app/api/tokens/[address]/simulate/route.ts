import { connection } from "next/server";
import { errorResponse } from "@/server/api/respond";
import { parseTradeSimulationRequest } from "@/server/api/query";
import { protectedGet } from "@/server/security/api";
import { getTradeSimulation, senderIsAllowed } from "@/server/trade";

/**
 * A verified and SIMULATED buy transaction for one token (src/server/trade/swap.ts). It builds
 * calldata for the pinned Universal Router, verifies it two ways, and runs it as an `eth_call`
 * at one pinned block. It signs nothing, sends nothing, asks for no approval and takes no wallet.
 * `sender` is an unauthenticated address claim: it is only ever simulated as. The returned bytes
 * are for inspection; nothing in this app sends them.
 *   200 { data: { status: "simulated" | "refused" | "unsupported", ... }, fetchedAt }
 *   400 { error: "invalid_request" }
 *   503 { error: "unverifiable", reason, retryAfter }   (treat as "do not trade")
 * Every response is fresh and `no-store`. Tighter rate limit than the quote: each call is about
 * three times the RPC work.
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const target = parseTradeSimulationRequest(request);
    if (!target.ok) return noStore(errorResponse("invalid_request"));
    const { token, amountIn, slippageBps, sender } = target.value;
    if (!senderIsAllowed(sender, token)) return noStore(errorResponse("invalid_request"));
    const result = await getTradeSimulation(token, amountIn, slippageBps, sender);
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
