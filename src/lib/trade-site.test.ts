import { describe, expect, it } from "vitest";
import { TRADE_SITE_HOST, tradeSiteBuyUrl, tradeSiteSellUrl } from "./trade-site";

const A = "0xa11e8702ffa9067b2655ebaa695593ee9ff0cccc";

describe("trade site links", () => {
  it("open Uniswap on Base with only the validated address in them", () => {
    expect(tradeSiteBuyUrl(A)).toBe(
      `https://app.uniswap.org/swap?chain=base&inputCurrency=ETH&outputCurrency=${A}`,
    );
    expect(tradeSiteSellUrl(A)).toBe(
      `https://app.uniswap.org/swap?chain=base&inputCurrency=${A}&outputCurrency=ETH`,
    );
    expect(new URL(tradeSiteBuyUrl(A)!).host).toBe(TRADE_SITE_HOST);
  });
  it("give no link for anything that is not an address", () => {
    for (const bad of ["", "0x123", `${A}&x=1`, "javascript:alert(1)", null, 42]) {
      expect(tradeSiteBuyUrl(bad)).toBeNull();
      expect(tradeSiteSellUrl(bad)).toBeNull();
    }
  });
});
