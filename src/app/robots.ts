import type { MetadataRoute } from "next";

/**
 * Asks the crawlers that `src/proxy.ts` and `cloudflare/guard.mjs` refuse to stay away. Everyone
 * else may crawl the plain pages, but not their filtered and sorted variants (`?tab=…`, `?sort=…`
 * and so on), which are the same coin over and over and cost a full page render each.
 * The refusals let every crawler read this file, so they can see the rule.
 */
export const REFUSED_CRAWLERS = [
  "GPTBot",
  "ChatGPT-User",
  "OAI-SearchBot",
  "ClaudeBot",
  "anthropic-ai",
  "CCBot",
  "Bytespider",
  "meta-externalagent",
  "SERankingBacklinksBot",
  "Amazonbot",
  "PetalBot",
  "AhrefsBot",
  "SemrushBot",
  "MJ12bot",
  "DotBot",
  "DataForSeoBot",
  "ImagesiftBot",
  "Diffbot",
  "Timpibot",
  "omgili",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: REFUSED_CRAWLERS, disallow: "/" },
      { userAgent: "*", allow: "/", disallow: "/*?" },
    ],
  };
}
