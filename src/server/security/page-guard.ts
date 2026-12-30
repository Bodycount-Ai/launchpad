import "server-only";

import { headers } from "next/headers";
import { connection } from "next/server";
import { cache } from "react";
import { getClientKey } from "./client-ip";
import { createRateLimiter } from "./rate-limit";

/**
 * Page-level rate limit. API routes are limited by `protectedGet`; pages are not covered by it,
 * yet a page that calls the data provider can spend our shared upstream allowance. Every page that
 * can reach the provider calls `guardPage()` first, once per incoming request, and hands the
 * resulting `PageAccess` to the loaders. The loaders require that value, so provider access without
 * passing the guard does not type-check.
 *
 * "Once per request": `cache()` makes repeated calls during one server render return the first
 * result, so even if two components called it, a request would be counted a single time.
 *
 * Reuses the same client identification and limiter as the API (unchanged). Same limits: per
 * process, best effort (docs/SECURITY.md). A limited page renders a message with HTTP 200, because
 * a server component cannot set the status.
 */

declare const accessBrand: unique symbol;
/** Proof that the request passed the page guard. Only `guardPage` can produce one. */
export interface PageAccess {
  readonly [accessBrand]: true;
}

export type PageGuardResult =
  { allowed: true; access: PageAccess } | { allowed: false; retryAfterSeconds: number };

export const PAGE_LIMIT = { limit: 60, windowMs: 60_000 } as const;

const limiter = createRateLimiter(PAGE_LIMIT);

export const guardPage = cache(async (): Promise<PageGuardResult> => {
  // Reads the clock inside the limiter, so opt out of prerendering first (Cache Components).
  await connection();
  const requestHeaders = await headers();
  const result = limiter.check(getClientKey(requestHeaders));
  if (!result.allowed) return { allowed: false, retryAfterSeconds: result.retryAfterSeconds };
  return { allowed: true, access: Object.freeze({}) as PageAccess };
});
