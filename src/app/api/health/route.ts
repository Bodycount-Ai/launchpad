import { connection } from "next/server";
import { protectedGet } from "@/server/security/api";

/**
 * Liveness probe. Reports that the server is up; it does not check upstream APIs and
 * returns no version, config or environment details. `connection()` opts out of prerendering
 * so the answer is produced per request, not frozen at build time.
 */
export const GET = protectedGet(
  async () => {
    await connection();
    return Response.json({ status: "ok" });
  },
  { limit: 60, windowMs: 60_000 },
);
