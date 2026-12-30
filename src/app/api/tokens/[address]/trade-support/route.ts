import { connection } from "next/server";
import { errorResponse } from "@/server/api/respond";
import { parseTradeSupportRequest } from "@/server/api/query";
import { protectedGet } from "@/server/security/api";
import { getTradeSupport } from "@/server/trade";

/**
 * Whether one token is inside the approved trade scope, decided from the chain alone (see
 * src/server/trade/resolve.ts). Read-only: it never touches a wallet and offers no way to trade.
 *   200 { data: { status: "supported" | "unsupported", ... }, fetchedAt }
 *   503 { error: "unverifiable", reason, retryAfter }   (treat as "do not trade")
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const target = parseTradeSupportRequest(request);
    if (!target.ok) return errorResponse("invalid_request");
    const verdict = await getTradeSupport(target.value);
    if (verdict.status === "unverifiable") {
      return Response.json(
        { error: "unverifiable", reason: verdict.reason, retryAfter: 5 },
        { status: 503, headers: { "Retry-After": "5" } },
      );
    }
    return Response.json({ data: verdict, fetchedAt: new Date().toISOString() });
  },
  { limit: 30, windowMs: 60_000 },
);
