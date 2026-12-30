/**
 * Cloudflare Worker entry for Bodycount AI. It runs the OpenNext build (.open-next/worker.js) and
 * adds two things. First, it refuses heavy automated traffic before the app starts (see
 * guard.mjs). Second, share cards (…/opengraph-image) are kept in Cloudflare's edge cache for the time
 * their own Cache-Control allows (5 minutes). Drawing a card is the heaviest work on the site, and
 * the free plan allows 10 ms of server time per visit, so a card is drawn at most once per 5 minutes
 * per Cloudflare location instead of on every fetch by a chat app. Pages are never cached here:
 * each carries its own security nonce.
 *
 * The edge cache only works on the site's own domain, not on the workers.dev address.
 */
import handler from "../.open-next/worker.js";
import { refusal } from "./guard.mjs";

const CARD_PATH = /^\/(?:token\/[0-9A-Za-z]{32,44}|most-wanted)\/opengraph-image$/;

/** @param {Request} request */
export function isCachedCard(request) {
  if (request.method !== "GET") return false;
  const url = new URL(request.url);
  return url.search === "" && CARD_PATH.test(url.pathname);
}

/** @param {Response} response */
export function mayStoreCard(response) {
  const cc = response.headers.get("cache-control") ?? "";
  return response.status === 200 && /\bpublic\b/.test(cc) && !/no-store|private/.test(cc);
}

const worker = {
  /**
   * @param {Request} request
   * @param {Record<string, unknown>} env
   * @param {{ waitUntil(p: Promise<unknown>): void }} ctx
   */
  async fetch(request, env, ctx) {
    const refused = refusal(request);
    if (refused) return refused;
    if (!isCachedCard(request)) return handler.fetch(request, env, ctx);
    const cache = /** @type {any} */ (globalThis.caches).default;
    const key = new Request(new URL(request.url).toString(), { method: "GET" });
    const hit = await cache.match(key);
    if (hit) return hit;
    const response = await handler.fetch(request, env, ctx);
    if (mayStoreCard(response)) ctx.waitUntil(cache.put(key, response.clone()));
    return response;
  },
};

export default worker;
