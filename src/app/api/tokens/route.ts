import { connection } from "next/server";
import { errorResponse, providerResponse } from "@/server/api/respond";
import { parseListQuery } from "@/server/api/query";
import { getTokenProvider } from "@/server/providers";
import { protectedGet } from "@/server/security/api";

/** Token list: `?limit&cursor&sortBy&type&q`. Validated here, validated again in the provider. */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const query = parseListQuery(request);
    if (!query.ok) return errorResponse("invalid_request");
    return providerResponse(await getTokenProvider().listTokens(query.value));
  },
  { limit: 30, windowMs: 60_000 },
);
