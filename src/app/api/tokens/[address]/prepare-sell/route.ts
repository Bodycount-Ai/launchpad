import { connection } from "next/server";
import { errorResponse } from "@/server/api/respond";
import { parsePrepareSellRequest } from "@/server/api/query";
import { protectedGet } from "@/server/security/api";
import { prepareTradeSell, senderIsAllowed } from "@/server/trade";

/**
 * A sell for the person's wallet to send, on a local fork of Base only (Phase 4.5b PR C). Bodycount
 * has no selling: with the Base mainnet switch on, this answers 404 (getSwapMode). It runs a
 * fresh sell quote, the control simulation, the sender's public balance and allowances, and the
 * full simulation when the sender is ready, with the D2 rules (slippage at most 3%, deadline
 * 60 seconds after the simulated block, valid for 15 seconds). It returns the verified transaction
 * only when the full simulation succeeded; otherwise the exact approvals still missing. The server
 * signs nothing and sends nothing; the browser checks the answer again and asks the wallet.
 *   200 { data: { status: "sell_prepared" | "refused" | "unsupported", ... }, fetchedAt }
 *   400 { error: "invalid_request" }
 *   404 { error: "not_found" }       (trading is off: neither fork mode nor the mainnet switch is on)
 *   503 { error: "unverifiable", reason, retryAfter }   (treat as "do not sell")
 * GET only (no state changes on the server), `no-store`, same rate limit as the buy.
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const target = parsePrepareSellRequest(request);
    if (!target.ok) return noStore(errorResponse("invalid_request"));
    const { token, amountIn, slippageBps, sender } = target.value;
    if (!senderIsAllowed(sender, token)) return noStore(errorResponse("invalid_request"));
    const result = await prepareTradeSell(token, amountIn, slippageBps, sender);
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
