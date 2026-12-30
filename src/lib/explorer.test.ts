import { describe, expect, it } from "vitest";
import { EXPLORER_HOST, explorerAddressUrl, explorerTxUrl } from "./explorer";
import { safeExternalUrl } from "./safe-url";
import { normalizeTxHash } from "./validation";

const ADDR = "0xA11e8702FFA9067B2655eBAA695593Ee9ff0cccc";
const TX = "0x" + "ab".repeat(32);

describe("explorer links", () => {
  it("builds fixed-host https links from validated values, lower-cased", () => {
    expect(explorerAddressUrl(ADDR)).toBe(`https://basescan.org/address/${ADDR.toLowerCase()}`);
    expect(explorerTxUrl(TX.toUpperCase().replace("0X", "0x"))).toBe(
      `https://basescan.org/tx/${TX}`,
    );
  });
  it("every built link passes the project's external URL filter and keeps the fixed host", () => {
    for (const u of [explorerAddressUrl(ADDR), explorerTxUrl(TX)]) {
      expect(safeExternalUrl(u)).toBe(u);
      expect(new URL(u!).hostname).toBe(EXPLORER_HOST);
    }
  });
  it.each([
    "",
    "0x123",
    ADDR + "/../../evil",
    ADDR + "?next=https://evil.example",
    "https://evil.example/" + ADDR,
    "javascript:alert(1)",
    `${ADDR} `,
    "0x" + "g".repeat(40),
    null,
    undefined,
    42,
  ])("refuses to link %j", (v) => {
    expect(explorerAddressUrl(v)).toBeNull();
    expect(explorerTxUrl(v)).toBeNull();
  });
  it("a transaction hash is not an address and an address is not a hash", () => {
    expect(explorerAddressUrl(TX)).toBeNull();
    expect(explorerTxUrl(ADDR)).toBeNull();
    expect(normalizeTxHash(TX)).toBe(TX);
  });
});
