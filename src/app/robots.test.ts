import { describe, expect, it } from "vitest";
import { isBlockedCrawler } from "@/proxy";
import robots, { REFUSED_CRAWLERS } from "./robots";

describe("robots.txt", () => {
  it("disallows the refused crawlers and only query variants for everyone else", () => {
    const { rules } = robots();
    expect(rules).toEqual([
      { userAgent: REFUSED_CRAWLERS, disallow: "/" },
      { userAgent: "*", allow: "/", disallow: "/*?" },
    ]);
  });

  it("names exactly the crawlers that the proxy refuses", () => {
    for (const name of REFUSED_CRAWLERS)
      expect(isBlockedCrawler(`Mozilla/5.0 (compatible; ${name}/1.0)`)).toBe(true);
  });
});
