import { connection } from "next/server";
import { errorResponse } from "@/server/api/respond";
import { parseTxStatusRequest } from "@/server/api/query";
import { protectedGet } from "@/server/security/api";
import { getTradeTxStatus } from "@/server/trade";

/**
 * Where one sent buy stands, read from the chain by hash (Phase 4.5b PR A; fork mode, or Base mainnet when its switch is on). Read
 * only: the transaction, its receipt and the blocks around it. Nothing is ever resent. Phase 4.5b
 * PR C adds `kind` (`sell`, `token_approval`, `permit2_approval`; `buy` when absent): the
 * transaction is checked against exactly that kind, and a confirmed sell also reports the ETH the
 * account received, measured from its balance.
 *   200 { data: { status: "observed", state, ... }, fetchedAt }
 *   400 { error: "invalid_request" }
 *   404 { error: "not_found" }       (trading is off: neither fork mode nor the mainnet switch is on)
 *   503 { error: "unverifiable", reason, retryAfter }   (the outcome is unknown for now)
 * The browser polls this about every three seconds while a buy is pending.
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const target = parseTxStatusRequest(request);
    if (!target.ok) return noStore(errorResponse("invalid_request"));
    const { hash, account, token, kind } = target.value;
    const result = await getTradeTxStatus(hash, account, token, kind);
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
  { limit: 60, windowMs: 60_000 },
);

function noStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}
