import { connection } from "next/server";
import { errorResponse } from "@/server/api/respond";
import { parseSellPreviewRequest } from "@/server/api/query";
import { protectedGet } from "@/server/security/api";
import { getSellPreview, senderIsAllowed } from "@/server/trade";

/**
 * A read-only SELL preview for one token (src/server/trade/swap.ts, Phase 4.5b PR B): a fresh quote
 * for selling `amountIn` token units for ETH, calldata for the pinned Universal Router built and
 * verified two ways (not returned), a control simulation that must reproduce the quote, the
 * sender's public balance and allowances, and the full simulation when the sender is ready. It
 * signs nothing, sends nothing, approves nothing and takes no wallet. `sender` is an
 * unauthenticated address claim: it is only ever simulated as.
 *   200 { data: { status: "sell_previewed" | "refused" | "unsupported", ... }, fetchedAt }
 *   400 { error: "invalid_request" }
 *   503 { error: "unverifiable", reason, retryAfter }   (treat as "do not trade")
 * Every response is fresh and `no-store`. Same rate limit as the buy simulation.
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const target = parseSellPreviewRequest(request);
    if (!target.ok) return noStore(errorResponse("invalid_request"));
    const { token, amountIn, slippageBps, sender } = target.value;
    if (!senderIsAllowed(sender, token)) return noStore(errorResponse("invalid_request"));
    const result = await getSellPreview(token, amountIn, slippageBps, sender);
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
