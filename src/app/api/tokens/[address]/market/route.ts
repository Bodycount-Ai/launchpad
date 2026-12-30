import { connection } from "next/server";
import { errorResponse, providerResponse } from "@/server/api/respond";
import { parseMarketRequest } from "@/server/api/query";
import { getTokenProvider } from "@/server/providers";
import { protectedGet } from "@/server/security/api";

/** Market numbers for one Base token. The address comes from the path and is validated. */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const target = parseMarketRequest(request);
    if (!target.ok) return errorResponse("invalid_request");
    return providerResponse(await getTokenProvider().getMarket(target.value));
  },
  { limit: 60, windowMs: 60_000 },
);
