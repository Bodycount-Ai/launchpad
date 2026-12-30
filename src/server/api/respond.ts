import "server-only";

import type { ProviderErrorCode, ProviderResult } from "@/server/providers/types";

/**
 * One response shape for every data route.
 *   success: { data, stale, fetchedAt }       (fetchedAt is an ISO time)
 *   failure: { error: "<code>", retryAfter? } (same `error` string field as the rate limiter and
 *                                              the generic 500 from protectedGet)
 * Error bodies carry a code only: never upstream bodies, URLs, stack traces or validation detail.
 */

const STATUS: Record<ProviderErrorCode, number> = {
  invalid_request: 400,
  not_found: 404,
  rate_limited: 429,
  upstream_unavailable: 503,
  invalid_upstream: 502,
};

export function errorResponse(code: ProviderErrorCode, retryAfterSeconds?: number): Response {
  const headers: Record<string, string> = {};
  const body: { error: ProviderErrorCode; retryAfter?: number } = { error: code };
  if (code === "rate_limited" || code === "upstream_unavailable") {
    // Always bounded, so a hostile upstream value cannot make us tell clients to wait for hours.
    const seconds = Math.min(Math.max(Math.ceil(retryAfterSeconds ?? 5), 1), 300);
    headers["Retry-After"] = String(seconds);
    body.retryAfter = seconds;
  }
  return Response.json(body, { status: STATUS[code], headers });
}

export function providerResponse<T>(result: ProviderResult<T>): Response {
  if (!result.ok) return errorResponse(result.error.code, result.error.retryAfterSeconds);
  return Response.json({
    data: result.data,
    stale: result.stale,
    fetchedAt: new Date(result.fetchedAt).toISOString(),
  });
}
