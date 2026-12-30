import { connection } from "next/server";
import { errorResponse, providerResponse } from "@/server/api/respond";
import { parseNoQuery } from "@/server/api/query";
import { getTokenProvider } from "@/server/providers";
import { protectedGet } from "@/server/security/api";

/** Trending list in the source's own ranking. Accepts no parameters. */
export const GET = protectedGet(
  async (request) => {
    await connection();
    if (!parseNoQuery(request).ok) return errorResponse("invalid_request");
    return providerResponse(await getTokenProvider().getTrending());
  },
  { limit: 30, windowMs: 60_000 },
);
