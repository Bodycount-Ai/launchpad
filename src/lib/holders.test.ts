import { describe, expect, it } from "vitest";
import { listedShare } from "./holders";

const h = (percent: number, label: string | null = null) => ({
  address: "0x" + "ab".repeat(20),
  amount: 1,
  percent,
  label,
});
const rows = [h(25.7, "Pool"), ...Array.from({ length: 12 }, () => h(3))];

describe("listedShare", () => {
  it("sums the first n rows, labelled or not", () => {
    expect(listedShare(rows, 10, { excludeLabelled: false })).toBeCloseTo(25.7 + 27, 5);
  });
  it("leaves labelled wallets out before taking the first n", () => {
    expect(listedShare(rows, 10, { excludeLabelled: true })).toBeCloseTo(30, 5);
  });
  it("is unavailable (not a smaller number) when fewer than n rows qualify", () => {
    expect(listedShare(rows.slice(0, 9), 10, { excludeLabelled: false })).toBeNull();
    expect(listedShare(rows.slice(0, 10), 10, { excludeLabelled: true })).toBeNull(); // 9 unlabelled
    expect(listedShare([], 10, { excludeLabelled: false })).toBeNull();
  });
  it("never exceeds 100 and rejects non-finite sums", () => {
    expect(listedShare(Array(10).fill(h(30)), 10, { excludeLabelled: false })).toBe(100);
    expect(listedShare(Array(10).fill(h(NaN)), 10, { excludeLabelled: false })).toBeNull();
  });
});
