import { describe, expect, it } from "vitest";
import {
  chainOfAddress,
  isSolanaAddress,
  isSolanaSignature,
  solanaBuyUrl,
  solanaExplorerTokenUrl,
  solanaSellUrl,
} from "./solana";
import { solanaWalletAppLinks } from "./wallet/open-in-app";

const MINT = "fTkT3ZwCBLerdrBcps6VRm6pZAu46ud9v8Bby52Z9F7";

describe("Solana addresses and links", () => {
  it("accepts real 32-byte base58 addresses and nothing else", () => {
    expect(isSolanaAddress(MINT)).toBe(true);
    expect(isSolanaAddress("So11111111111111111111111111111111111111112")).toBe(true);
    expect(isSolanaAddress("11111111111111111111111111111111")).toBe(true);
    expect(isSolanaAddress(MINT.toLowerCase())).toBe(false); // l is not base58
    expect(isSolanaAddress("0x50d2280441372486beecdd328c1854743ebacb07")).toBe(false);
    expect(isSolanaAddress(`${MINT}x`)).toBe(false);
    expect(isSolanaAddress("")).toBe(false);
    expect(isSolanaAddress(null)).toBe(false);
  });

  it("tells signatures from addresses", () => {
    const sig =
      "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
    expect(isSolanaSignature(sig)).toBe(true);
    expect(isSolanaSignature(MINT)).toBe(false);
  });

  it("builds Jupiter and Solscan links only for a valid mint", () => {
    expect(solanaBuyUrl(MINT)).toBe(
      `https://jup.ag/swap?sell=So11111111111111111111111111111111111111112&buy=${MINT}`,
    );
    expect(solanaSellUrl(MINT)).toBe(
      `https://jup.ag/swap?sell=${MINT}&buy=So11111111111111111111111111111111111111112`,
    );
    expect(solanaExplorerTokenUrl(MINT)).toBe(`https://solscan.io/token/${MINT}`);
    expect(solanaBuyUrl("javascript:alert(1)")).toBeNull();
    expect(solanaExplorerTokenUrl("../x")).toBeNull();
  });

  it("knows which chain an address is on", () => {
    expect(chainOfAddress("0xabc")).toBe("base");
    expect(chainOfAddress(MINT)).toBe("solana");
  });

  it("opens this site only, in Phantom or Solflare", () => {
    const links = solanaWalletAppLinks("/launch/solana");
    expect(links.map((l) => l.href)).toEqual([
      "https://phantom.com/ul/browse/https%3A%2F%2Fwww.bodycountai.lol%2Flaunch%2Fsolana?ref=https%3A%2F%2Fwww.bodycountai.lol",
      "https://solflare.com/ul/v1/browse/https%3A%2F%2Fwww.bodycountai.lol%2Flaunch%2Fsolana?ref=https%3A%2F%2Fwww.bodycountai.lol",
    ]);
    expect(solanaWalletAppLinks("//evil.example/x")[0]!.href).toContain(
      encodeURIComponent("https://www.bodycountai.lol/"),
    );
  });
});
