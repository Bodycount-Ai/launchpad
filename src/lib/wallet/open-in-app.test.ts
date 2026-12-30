import { describe, expect, it } from "vitest";
import { sitePageUrl, solanaWalletAppLinks, walletAppLinks } from "./open-in-app";

describe("open in wallet app links", () => {
  it("keeps the current path and query on this site, and drops the #part", () => {
    expect(sitePageUrl("/token/0xabc?tab=holders#x")).toBe(
      "https://www.bodycountai.lol/token/0xabc?tab=holders",
    );
    expect(sitePageUrl("/")).toBe("https://www.bodycountai.lol/");
  });

  it("never points anywhere but this site", () => {
    for (const bad of [
      "//evil.example/x",
      "https://evil.example/",
      "javascript:alert(1)",
      "/\\\\evil.example",
      "/ space",
      "",
      null,
      undefined,
      `/${"a".repeat(600)}`,
    ]) {
      expect(sitePageUrl(bad)).toBe("https://www.bodycountai.lol/");
    }
  });

  it("builds each wallet's documented link", () => {
    const [mm, cb, ph] = walletAppLinks("/most-wanted");
    expect(mm.href).toBe("https://link.metamask.io/dapp/www.bodycountai.lol/most-wanted");
    expect(cb.href).toBe(
      "https://go.cb-w.com/dapp?cb_url=https%3A%2F%2Fwww.bodycountai.lol%2Fmost-wanted",
    );
    expect(ph.href).toBe(
      "https://phantom.com/ul/browse/https%3A%2F%2Fwww.bodycountai.lol%2Fmost-wanted?ref=https%3A%2F%2Fwww.bodycountai.lol",
    );
  });
  it("keeps Bodycount's own test address when the page is open there, and no other host", () => {
    const test = "https://bodycount-solana-test.example-account.workers.dev";
    expect(sitePageUrl("/solana-setup", test)).toBe(`${test}/solana-setup`);
    expect(sitePageUrl("/solana-setup", "https://evil.example")).toBe(
      "https://www.bodycountai.lol/solana-setup",
    );
    expect(sitePageUrl("//evil.example/x", test)).toBe(`${test}/`);
    const phantom = solanaWalletAppLinks("/solana-setup", test).find((l) => l.id === "phantom")!;
    expect(phantom.href).toBe(
      `https://phantom.com/ul/browse/${encodeURIComponent(`${test}/solana-setup`)}?ref=${encodeURIComponent(test)}`,
    );
  });
});
