import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { config, isBlockedCrawler, proxy } from "./proxy";

const matches = (url: string, headers: Record<string, string> = {}) =>
  unstable_doesMiddlewareMatch({ config, nextConfig: {}, url, headers });

describe("proxy matcher", () => {
  it.each(["/", "/nope", "/token/0xabc", "/apidocs", "/api-status", "/apiary/x", "/favicon.icox"])(
    "runs for page %s (including paths that merely start with 'api')",
    (url) => expect(matches(url)).toBe(true),
  );

  it.each(["/_next/static/chunks/a.js", "/favicon.ico"])("skips build asset %s", (url) =>
    expect(matches(url)).toBe(false),
  );

  const prefetchHeaders: Record<string, string>[] = [
    { purpose: "prefetch" },
    { "next-router-prefetch": "1" },
    { "sec-purpose": "prefetch" },
  ];
  it.each(prefetchHeaders)("does NOT skip requests that claim to be a prefetch: %j", (headers) =>
    expect(matches("/", headers)).toBe(true),
  );
});

describe("proxy (CSP middleware)", () => {
  const run = (url: string) => proxy(new NextRequest(`http://localhost${url}`));

  it("sets a CSP header with a fresh nonce on every request", () => {
    const nonceOf = () =>
      /'nonce-([^']+)'/.exec(run("/").headers.get("content-security-policy") ?? "")?.[1];
    const a = nonceOf();
    const b = nonceOf();
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it.each(["/apidocs", "/api-status", "/apiary"])("protects page %s", (url) => {
    expect(run(url).headers.get("content-security-policy")).toContain("script-src");
  });

  it.each(["/api", "/api/health", "/api/tokens/x"])(
    "leaves API path %s to next.config.ts headers",
    (url) => expect(run(url).headers.get("content-security-policy")).toBeNull(),
  );

  describe("genuine 404 for malformed token addresses", () => {
    const rewriteTarget = (url: string) => run(url).headers.get("x-middleware-rewrite") ?? null;
    const VALID = "0x1111111111111111111111111111111111111111";

    it.each([
      "/token/not-an-address",
      "/token/0x123",
      `/token/${VALID}0`,
      "/token/0x" + "g".repeat(40),
      "/token/..%2F..%2Fapi%2Fhealth",
      "/token/%3Cscript%3E",
      "/token/%E0%A4%A",
      "/token/%00",
      "/token/fTkT3ZwCBLerdrBcps6VRm6pZAu46ud9v8Bby52Z9F70", // 0 is not base58
      "/token/ftkt3zwcblerdrbcps6vrm6pzau46ud9v8bby52z9f7", // l is not base58
    ])("rewrites %s to a route that does not exist (so Next answers 404)", (url) => {
      expect(rewriteTarget(url)).toContain("/_invalid-token-address");
    });

    it.each([
      VALID,
      VALID.toUpperCase().replace("0X", "0x"),
      `${VALID}/`,
      "fTkT3ZwCBLerdrBcps6VRm6pZAu46ud9v8Bby52Z9F7", // a Bodycount coin on Solana
    ])("lets valid address %s through to the page", (addr) => {
      const path = addr.startsWith("/") ? addr : `/token/${addr}`;
      expect(rewriteTarget(path)).toBeNull();
    });

    it("still sets the CSP (with a nonce) on the 404 response", () => {
      const csp = run("/token/nope").headers.get("content-security-policy") ?? "";
      expect(csp).toMatch(/'nonce-[^']+'/);
      expect(csp).toContain("script-src");
    });

    it("does not touch other paths", () => {
      for (const url of ["/", "/tokens/nope", "/token", "/other/token/nope"]) {
        expect(rewriteTarget(url), url).toBeNull();
      }
    });
  });
});

describe("proxy blocks the heavy crawlers", () => {
  const META_AI =
    "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)";
  const SE_RANKING =
    "Mozilla/5.0 (compatible; SERankingBacklinksBot/1.0; +https://seranking.com/backlinks-crawler)";
  const TOKEN = "/token/0x1111111111111111111111111111111111111111";
  const runAs = (url: string, ua?: string) =>
    proxy(
      new NextRequest(
        `http://localhost${url}`,
        ua === undefined ? {} : { headers: { "user-agent": ua } },
      ),
    );

  it.each([META_AI, SE_RANKING, META_AI.toUpperCase(), "serankingbacklinksbot"])(
    "refuses %s with a plain 403 before any page work",
    (ua) => {
      for (const url of [TOKEN, "/", "/launches", "/token/nope", "/api/health"]) {
        const res = runAs(url, ua);
        expect(res.status, url).toBe(403);
        expect(res.headers.get("x-middleware-next"), url).toBeNull();
        expect(res.headers.get("x-middleware-rewrite"), url).toBeNull();
      }
    },
  );

  it("still lets a blocked crawler read /robots.txt", () => {
    expect(runAs("/robots.txt", META_AI).status).toBe(200);
    expect(runAs("/robots.txt", META_AI).headers.get("x-middleware-next")).toBe("1");
  });

  it.each([
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "meta-externalfetcher/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    "Twitterbot/1.0",
    "TelegramBot (like TwitterBot)",
    "WhatsApp/2.23.20.0",
    "",
  ])("lets %j through to the page as before", (ua) => {
    const res = runAs(TOKEN, ua);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("content-security-policy")).toContain("script-src");
  });

  it("lets a request with no user agent through", () => {
    expect(runAs(TOKEN).headers.get("x-middleware-next")).toBe("1");
  });

  it("isBlockedCrawler matches only the two names", () => {
    expect(isBlockedCrawler(null)).toBe(false);
    expect(isBlockedCrawler("meta-externalfetcher/1.1")).toBe(false);
    expect(isBlockedCrawler(META_AI)).toBe(true);
    expect(isBlockedCrawler(SE_RANKING)).toBe(true);
  });
});
