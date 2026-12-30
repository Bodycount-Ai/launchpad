import { describe, expect, it } from "vitest";
import { formatEthWei } from "./eth";

describe("formatEthWei", () => {
  it("cuts to six decimals without rounding", () => {
    expect(formatEthWei("1234567890123456789")).toBe("1.234567");
    expect(formatEthWei("999999999999999999")).toBe("0.999999");
  });
  it("drops trailing zeros and shows whole numbers bare", () => {
    expect(formatEthWei(BigInt(10) ** BigInt(16))).toBe("0.01");
    expect(formatEthWei("2000000000000000000")).toBe("2");
    expect(formatEthWei("0")).toBe("0");
  });
  it("shows an amount below the cut as 0", () => {
    expect(formatEthWei("1")).toBe("0");
  });
});
