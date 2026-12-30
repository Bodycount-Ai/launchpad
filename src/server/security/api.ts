import "server-only";

import { unstable_rethrow } from "next/navigation";
import { isFixtureMode } from "@/server/providers/fixture-mode";
import { getClientKey } from "./client-ip";
import { createRateLimiter } from "./rate-limit";

interface ApiOptions {
  /** Requests allowed per client per window. */
  limit: number;
  windowMs: number;
}

/** Copy of `response` with extra headers. Never mutates the original: some are immutable. */
function withHeaders(response: Response, extra: Record<string, string>): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Wrap a GET route handler with rate limiting. Every public API route must use this
 * (enforced by a guard test). Returns 429 with `Retry-After` when the limit is exceeded.
 *
 * Unexpected errors are logged server-side and returned as a generic 500, so internals are never
 * leaked to clients. Next.js's own control-flow errors (redirect(), notFound(), dynamic-rendering
 * bailouts) are re-thrown untouched so the framework can handle them.
 */
export function protectedGet(
  handler: (request: Request) => Response | Promise<Response>,
  { limit, windowMs }: ApiOptions,
) {
  const limiter = createRateLimiter({ limit, windowMs });

  async function respond(request: Request): Promise<Response> {
    try {
      const result = limiter.check(getClientKey(request.headers));
      const rateHeaders = {
        "RateLimit-Limit": String(result.limit),
        "RateLimit-Remaining": String(result.remaining),
      };

      if (!result.allowed) {
        return Response.json(
          { error: "rate_limited", retryAfter: result.retryAfterSeconds },
          {
            status: 429,
            headers: { ...rateHeaders, "Retry-After": String(result.retryAfterSeconds) },
          },
        );
      }

      return withHeaders(await handler(request), rateHeaders);
    } catch (error) {
      unstable_rethrow(error);
      console.error("API handler failed:", error);
      return Response.json({ error: "internal_error" }, { status: 500 });
    }
  }

  // In fixture mode (e2e tests only) every response says so, so recorded data cannot be mistaken
  // for live data by a client of a misconfigured server. The page banner covers HTML pages.
  return async function GET(request: Request): Promise<Response> {
    const response = await respond(request);
    return isFixtureMode() ? withHeaders(response, { "X-Fixture-Data": "1" }) : response;
  };
}

/** The largest POST body any approved route accepts (a 1 MB logo as base64, plus fields). */
export const MAX_POST_BYTES = 1_500_000;

/**
 * Why a POST is refused before its handler runs. Exported for tests.
 * - It must say it is JSON (`content-type: application/json`): an HTML form cannot send that
 *   cross-site without a CORS preflight, which this app never answers.
 * - It must carry an `Origin` equal to the request's own origin (its URL's, or its scheme with
 *   the Host header), and `Sec-Fetch-Site`, when the
 *   browser sends it, must be `same-origin`. A cross-site page, an <img> or a link can never pass.
 * - Its declared size must be within `MAX_POST_BYTES` (the handler reads at most that many bytes).
 */
export function postRefusal(request: Request): string | null {
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json(\s*;|$)/i.test(type.trim())) return "unsupported_media_type";
  const origin = request.headers.get("origin");
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return "forbidden";
  }
  // The request's own origin: its URL, or the same scheme with the Host header the browser sent
  // (a development server can report its URL as localhost while the page is on 127.0.0.1). A
  // cross-site page cannot choose the Host its request goes to, so this stays same-origin.
  const own = new Set([url.origin]);
  const host = request.headers.get("host");
  if (
    (host && /^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$/i.test(host)) ||
    (host && /^\[[0-9a-f:]+\](:[0-9]{1,5})?$/i.test(host))
  ) {
    own.add(`${url.protocol}//${host.toLowerCase()}`);
  }
  if (!origin || !own.has(origin.toLowerCase())) return "forbidden";
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return "forbidden";
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d{1,9}$/.test(length) || Number(length) > MAX_POST_BYTES)) {
    return "too_large";
  }
  return null;
}

/** Read a POST body as JSON, at most `MAX_POST_BYTES`. Null for anything else. */
export async function readJsonBody(request: Request): Promise<unknown> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_POST_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(all)) as unknown;
  } catch {
    return null;
  }
}

/**
 * Wrap a POST route handler (only the routes in tests/guards.ts `POST_ROUTES`): same-origin JSON
 * only (`postRefusal`), rate limited per client, `no-store`, errors logged and returned generic.
 * The handler receives the parsed body; an unreadable body is a 400 before it runs.
 */
export function protectedPost(
  handler: (request: Request, body: unknown) => Response | Promise<Response>,
  { limit, windowMs }: ApiOptions,
) {
  const limiter = createRateLimiter({ limit, windowMs });
  return async function POST(request: Request): Promise<Response> {
    const noStore = { "Cache-Control": "no-store" };
    try {
      const refusal = postRefusal(request);
      if (refusal) {
        const status =
          refusal === "unsupported_media_type" ? 415 : refusal === "too_large" ? 413 : 403;
        return Response.json({ error: refusal }, { status, headers: noStore });
      }
      const result = limiter.check(getClientKey(request.headers));
      if (!result.allowed) {
        return Response.json(
          { error: "rate_limited", retryAfter: result.retryAfterSeconds },
          {
            status: 429,
            headers: { ...noStore, "Retry-After": String(result.retryAfterSeconds) },
          },
        );
      }
      const body = await readJsonBody(request);
      if (body === null || typeof body !== "object") {
        return Response.json({ error: "invalid_request" }, { status: 400, headers: noStore });
      }
      return withHeaders(await handler(request, body), noStore);
    } catch (error) {
      unstable_rethrow(error);
      console.error("API handler failed:", error);
      return Response.json({ error: "internal_error" }, { status: 500, headers: noStore });
    }
  };
}
