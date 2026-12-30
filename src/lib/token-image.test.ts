import { describe, expect, it } from "vitest";
import { TOKEN_IMAGE_HOSTS, tokenImageUrl } from "./token-image";

const CID1 = "bafkreib3deh2tbw44khkxizojdqzz33sjgvdwue4fcgbblbc7tpnflaghm";
const CID0 = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";

describe("tokenImageUrl", () => {
  it("keeps https URLs on the reviewed hosts (shapes from recorded responses)", () => {
    const pinata = `https://clankerworld.mypinata.cloud/ipfs/${CID1}`;
    const cf =
      "https://imagedelivery.net/BXluQx4ige9GuW0Ia56BHw/1aa7e8c5-902a-41ae-42f0-276e51b0a300/original";
    expect(tokenImageUrl(pinata)).toBe(pinata);
    expect(tokenImageUrl(cf)).toBe(cf);
    expect(tokenImageUrl(`  ${pinata}  `)).toBe(pinata);
  });

  it("maps ipfs:// URIs to the public gateway", () => {
    expect(tokenImageUrl(`ipfs://${CID1}`)).toBe(`https://ipfs.io/ipfs/${CID1}`);
    expect(tokenImageUrl(`ipfs://ipfs/${CID1}`)).toBe(`https://ipfs.io/ipfs/${CID1}`);
    expect(tokenImageUrl(`IPFS://${CID0}/logo.png`)).toBe(`https://ipfs.io/ipfs/${CID0}/logo.png`);
    expect(tokenImageUrl(`ipfs://${CID1}/`)).toBe(`https://ipfs.io/ipfs/${CID1}`);
  });

  it("moves /ipfs/ paths on other gateways to the public gateway", () => {
    expect(tokenImageUrl(`https://gateway.pinata.cloud/ipfs/${CID1}`)).toBe(
      `https://ipfs.io/ipfs/${CID1}`,
    );
    expect(tokenImageUrl(`https://cloudflare-ipfs.com/ipfs/${CID0}/a/b.png`)).toBe(
      `https://ipfs.io/ipfs/${CID0}/a/b.png`,
    );
  });

  it("refuses an image on any other host (the card shows its placeholder)", () => {
    expect(tokenImageUrl("https://moltbunker.com/moltbot_head.png")).toBeNull();
    expect(tokenImageUrl("https://evil.example.com/x.png")).toBeNull();
    expect(tokenImageUrl("https://clankerworld.mypinata.cloud.evil.com/ipfs/x")).toBeNull();
    expect(tokenImageUrl("https://notipfs.io/ipfs/x")).toBeNull();
  });

  it.each([
    undefined,
    null,
    42,
    {},
    "",
    "   ",
    "javascript:alert(1)",
    "data:image/svg+xml,<svg onload=alert(1)>",
    "http://clankerworld.mypinata.cloud/ipfs/" + CID1,
    "//clankerworld.mypinata.cloud/ipfs/" + CID1,
    "https://user:pw@clankerworld.mypinata.cloud/ipfs/" + CID1,
    "https://clankerworld.mypinata.cloud:8443/ipfs/" + CID1,
    "https://127.0.0.1/ipfs/" + CID1,
    "https://localhost/ipfs/" + CID1,
    "ipfs://not-a-cid",
    `ipfs://${CID1}/../../etc/passwd`,
    `ipfs://${CID1}/a%2F..`,
    `ipfs://${CID1}/a b.png`,
    `https://gateway.pinata.cloud/ipfs/${CID1}?filename=x`,
    `https://gateway.pinata.cloud/ipfs/${CID1}/..`,
    "https://clankerworld.mypinata.cloud/" + "a".repeat(3000),
  ])("refuses %j", (input) => {
    expect(tokenImageUrl(input)).toBeNull();
  });

  it("only ever returns https URLs on the reviewed hosts", () => {
    const inputs = [
      `ipfs://${CID1}`,
      `https://clankerworld.mypinata.cloud/ipfs/${CID1}`,
      `https://dweb.link/ipfs/${CID0}`,
    ];
    for (const i of inputs) {
      const out = new URL(tokenImageUrl(i)!);
      expect(out.protocol).toBe("https:");
      expect(TOKEN_IMAGE_HOSTS).toContain(out.hostname);
    }
  });
});
