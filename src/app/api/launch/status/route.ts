import { connection } from "next/server";
import { normalizeAddress, normalizeTxHash } from "@/lib/validation";
import { protectedGet } from "@/server/security/api";
import { getLaunchTxStatus } from "@/server/trade";

/**
 * Where one sent launch or fee claim stands, read from the chain
 * (?hash=0x..&account=0x..&kind=launch|claim). Read only; nothing is ever resent.
 *   200 { data: LaunchTxStatus }    400 invalid_request    404 not_found (sends are off)
 *   503 unverifiable (the outcome is unknown for now)
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const url = new URL(request.url);
    const hash = normalizeTxHash(url.searchParams.get("hash"));
    const account = normalizeAddress(url.searchParams.get("account"));
    const kind = url.searchParams.get("kind");
    if (!hash || !account || (kind !== "launch" && kind !== "claim")) {
      return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
    }
    const result = await getLaunchTxStatus(hash, account, kind);
    if (result === null)
      return Response.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    if (result.status === "unverifiable") {
      return Response.json(
        { error: "unverifiable", reason: result.reason, retryAfter: 3 },
        { status: 503, headers: { ...NO_STORE, "Retry-After": "3" } },
      );
    }
    return Response.json(
      { data: result, fetchedAt: new Date().toISOString() },
      { headers: NO_STORE },
    );
  },
  { limit: 60, windowMs: 60_000 },
);

const NO_STORE = { "Cache-Control": "no-store" };
