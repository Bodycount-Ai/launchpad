import { connection } from "next/server";
import { checkDraft } from "@/lib/launch/draft";
import { normalizeAddress } from "@/lib/validation";
import { prepareLaunch } from "@/server/launch/prepare";
import { protectedPost } from "@/server/security/api";

/**
 * The launch transaction for the person's wallet to send, built by Clanker's launch API and then
 * decoded and checked here against the reviewed draft (src/server/trade/launch-verify.ts). The
 * server signs nothing and sends nothing; the browser checks the answer again before the wallet.
 * POST because the body carries the logo (up to 1 MB); it changes nothing on this server.
 *   200 { data: PreparedLaunch }
 *   400 { error: "invalid_request", problem }
 *   404 { error: "launches_off" }       (neither fork mode nor the Base mainnet switch is on)
 *   409 / 422 / 429 / 502 / 503 { error: refusal, detail? }
 */
export const POST = protectedPost(
  async (_request, body) => {
    await connection();
    const b = body as { creator?: unknown; draft?: unknown };
    const creator = normalizeAddress(b.creator);
    if (!creator || !b.draft || typeof b.draft !== "object") {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    const checked = checkDraft(b.draft as Record<string, unknown>);
    if (!checked.ok) {
      return Response.json({ error: "invalid_request", problem: checked.problem }, { status: 400 });
    }
    const result = await prepareLaunch(creator, checked.draft);
    if (result.ok) return Response.json({ data: result.launch });
    const status =
      result.refusal === "launches_off"
        ? 404
        : result.refusal === "rate_limited"
          ? 429
          : result.refusal === "image_rejected"
            ? 422
            : result.refusal === "clanker_refused" || result.refusal === "launch_fee_too_high"
              ? 409
              : result.refusal === "verification_failed"
                ? 502
                : 503;
    const headers: HeadersInit = result.retryAfter
      ? { "Retry-After": String(result.retryAfter) }
      : {};
    return Response.json({ error: result.refusal, detail: result.detail }, { status, headers });
  },
  { limit: 10, windowMs: 10 * 60_000 },
);
