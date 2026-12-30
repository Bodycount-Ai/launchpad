import { describe, expect, it } from "vitest";
import { creatorHoldings, parseThreshold } from "./concentration";

const h = (address: string, percent: number, label: string | null) => ({
  address,
  percent,
  amount: 1,
  label,
});

describe("parseThreshold", () => {
  it("accepts only the offered thresholds", () => {
    expect(parseThreshold("20")).toBe(20);
    expect(parseThreshold("50")).toBe(50);
    expect(parseThreshold("25")).toBe(30);
    expect(parseThreshold(null)).toBe(30);
    expect(parseThreshold("abc")).toBe(30);
  });
});

describe("creatorHoldings", () => {
  it("returns only wallets the source labels as creator or dev", () => {
    expect(
      creatorHoldings([
        h("0x1", 40, "Pool"),
        h("0x2", 5, "Creator"),
        h("0x3", 2, null),
        h("0x4", 1, "Dev wallet"),
        h("0x5", 1, "Creatorx"),
      ]),
    ).toEqual([
      { address: "0x2", percent: 5 },
      { address: "0x4", percent: 1 },
    ]);
  });
});
