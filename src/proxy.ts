import { NextResponse, type NextRequest } from "next/server";
import { buildCsp } from "@/server/security/csp";
import { isEvmAddress } from "@/lib/validation";
import { isSolanaAddress } from "@/lib/solana";

/** `/token/<one segment>`; the segment is still percent-encoded here. */
const TOKEN_PATH = /^\/token\/([^/]+)\/?$/;

/** A path that matches no route, so Next renders `app/not-found.tsx` with a real 404 status. */
const NO_SUCH_ROUTE = "/_invalid-token-address";

/**
 * Crawlers that used up most of the free server time. On Cloudflare the Worker refuses the same
 * list earlier (cloudflare/guard.mjs, keep the two in step). History (24 Dec 2026: Meta's AI training crawler
 * and SE Ranking's backlink bot opened /token pages hundreds of times an hour). They are refused
 * here, before any page renders, so they cost almost nothing. On 30 Dec 2026 OpenAI's GPTBot did
 * the same on Cloudflare, so the AI training and SEO crawlers below were added. Matched by these
 * names only: Meta's link-preview fetchers (`facebookexternalhit`, `meta-externalfetcher`),
 * Googlebot and every other visitor are not affected. They may still read /robots.txt, which
 * tells them the same thing politely.
 */
const BLOCKED_CRAWLERS =
  /gptbot|chatgpt-user|oai-searchbot|claudebot|anthropic-ai|ccbot|bytespider|meta-externalagent|serankingbacklinksbot|amazonbot|petalbot|ahrefsbot|semrushbot|mj12bot|dotbot|dataforseobot|imagesiftbot|diffbot|timpibot|omgili/i;

export function isBlockedCrawler(userAgent: string | null): boolean {
  return userAgent !== null && BLOCKED_CRAWLERS.test(userAgent);
}

/**
 * Runs for every page request (see `config.matcher`). Generates a fresh nonce per request and
 * attaches a strict Content-Security-Policy. Next.js reads the nonce from the request's CSP
 * header and applies it to its own scripts and styles.
 *
 * It deliberately does NOT skip prefetch requests: a prefetched document that arrives without
 * a CSP header would later be rendered without protection or nonces.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // First, and before any other work: refuse the blocked crawlers (see BLOCKED_CRAWLERS).
  if (pathname !== "/robots.txt" && isBlockedCrawler(request.headers.get("user-agent"))) {
    return new NextResponse("Forbidden", {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  // API routes get their own locked-down headers from next.config.ts. The check uses an exact
  // path boundary so that pages such as /apidocs or /api-status are still protected.
  if (pathname === "/api" || pathname.startsWith("/api/")) return NextResponse.next();

  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp({ nonce, isDev: process.env.NODE_ENV === "development" });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("content-security-policy", csp);

  // A genuine 404 for a malformed token address. A page-level notFound() cannot do this: with
  // Cache Components the prerendered shell starts a 200 response before the page runs, so the
  // status can no longer change. The proxy runs before any rendering, so it can. It also means a
  // malformed address never reaches the page limiter or the provider.
  const tokenSegment = TOKEN_PATH.exec(pathname)?.[1];
  const decoded = tokenSegment === undefined ? undefined : safeDecode(tokenSegment);
  // Base coins are 0x addresses; Bodycount's Solana coins are base58 mints.
  if (decoded !== undefined && !isEvmAddress(decoded) && !isSolanaAddress(decoded)) {
    const url = request.nextUrl.clone();
    url.pathname = NO_SUCH_ROUTE;
    const notFound = NextResponse.rewrite(url, { request: { headers: requestHeaders } });
    notFound.headers.set("content-security-policy", csp);
    return notFound;
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("content-security-policy", csp);
  return response;
}

/** Everything except fingerprinted static build output and the favicon. */
export const config = {
  matcher: ["/((?!_next/static/|favicon\\.ico$).*)"],
};

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return "";
  }
}
