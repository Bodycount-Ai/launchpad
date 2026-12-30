import { connection } from "next/server";
import { errorResponse } from "@/server/api/respond";
import { parseTradeQuoteRequest } from "@/server/api/query";
import { protectedGet } from "@/server/security/api";
import { getTradeQuote } from "@/server/trade";

/**
 * A read-only preview of an exact-input buy of one token with native ETH (see
 * src/server/trade/quote.ts). It is a calculation: it builds no transaction, needs no wallet and
 * offers no way to trade. Every response is fresh and `no-store`.
 *   200 { data: { status: "quoted" | "refused" | "unsupported", ... }, fetchedAt }
 *   400 { error: "invalid_request" }
 *   503 { error: "unverifiable", reason, retryAfter }   (treat as "do not trade")
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const target = parseTradeQuoteRequest(request);
    if (!target.ok) return noStore(errorResponse("invalid_request"));
    const { token, amountIn, slippageBps } = target.value;
    const result = await getTradeQuote(token, amountIn, slippageBps);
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
  { limit: 10, windowMs: 60_000 },
);

function noStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}
