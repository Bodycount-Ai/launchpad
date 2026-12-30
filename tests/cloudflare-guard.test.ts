import { describe, expect, it } from "vitest";
import { BLOCKED_CRAWLERS, refusal } from "../cloudflare/guard.mjs";
import { REFUSED_CRAWLERS } from "@/app/robots";

const SITE = "https://www.bodycountai.lol";
const GPTBOT =
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.4; +https://openai.com/gptbot)";
const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";

function req(path: string, ua: string | null, asn?: number): Request {
  const r = new Request(SITE + path, { headers: ua ? { "user-agent": ua } : {} });
  if (asn !== undefined) Object.defineProperty(r, "cf", { value: { asn } });
  return r;
}

describe("Cloudflare guard", () => {
  it("refuses GPTBot on coin pages with filters, before the app runs", () => {
    const res = refusal(
      req("/token/0x1111111111111111111111111111111111111111?tab=trades&sort=new", GPTBOT),
    );
    expect(res?.status).toBe(403);
    expect(res?.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses the polling hosting network on the home page", () => {
    expect(
      refusal(req("/", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0", 214783))
        ?.status,
    ).toBe(403);
  });

  it("lets every crawler read robots.txt", () => {
    expect(refusal(req("/robots.txt", GPTBOT))).toBeNull();
    expect(refusal(req("/robots.txt", null, 214783))).toBeNull();
  });

  it("lets people, search engines and link previews through", () => {
    for (const ua of [
      SAFARI,
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      "TelegramBot (like TwitterBot)",
      "Twitterbot/1.0",
      "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
      null,
    ]) {
      expect(
        refusal(req("/token/0x1111111111111111111111111111111111111111", ua, 13335)),
      ).toBeNull();
    }
  });

  it("refuses the same crawlers that robots.txt names", () => {
    for (const name of REFUSED_CRAWLERS) expect(BLOCKED_CRAWLERS.test(name)).toBe(true);
  });
});
