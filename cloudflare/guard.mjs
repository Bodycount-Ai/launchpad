/**
 * Cheap refusals that run in the Worker before the Next.js app starts, so a refused request costs
 * almost no server time. The free plan allows about 10 ms of server time per request, and a page
 * render takes far more, so heavy automated traffic made real requests fail.
 *
 * What it refuses (30 Dec 2026, from the Worker's own logs over 24 hours: 805 of about 4,470
 * requests went over the time limit, and all but 2 of them were these two):
 * - AI training crawlers, matched by their published names. OpenAI's GPTBot opened coin pages
 *   with every combination of tab, sort and time filters, about 450 times. These crawlers are
 *   not search engines: Googlebot, Bingbot, link-preview fetchers and people are not affected.
 * - One hosting network (AS214783, DedicatedNodes) that opened the home page every 10 to 30
 *   seconds from a single address, all day, with a made-up desktop browser name. People do not
 *   browse from a hosting company's servers.
 *
 * /robots.txt stays open to everyone, so the crawlers can read the same rule politely.
 */

export const BLOCKED_CRAWLERS =
  /gptbot|chatgpt-user|oai-searchbot|claudebot|anthropic-ai|ccbot|bytespider|meta-externalagent|serankingbacklinksbot|amazonbot|petalbot|ahrefsbot|semrushbot|mj12bot|dotbot|dataforseobot|imagesiftbot|diffbot|timpibot|omgili/i;

/** Networks refused outright (hosting companies seen polling the site non-stop). */
export const BLOCKED_ASNS = new Set([214783]);

/**
 * @param {Request} request
 * @returns {Response | null} a refusal, or null to let the request through
 */
export function refusal(request) {
  const url = new URL(request.url);
  if (url.pathname === "/robots.txt") return null;
  const ua = request.headers.get("user-agent");
  const asn = /** @type {any} */ (request).cf?.asn;
  if (
    (ua !== null && BLOCKED_CRAWLERS.test(ua)) ||
    (typeof asn === "number" && BLOCKED_ASNS.has(asn))
  ) {
    return new Response("Forbidden", {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return null;
}
