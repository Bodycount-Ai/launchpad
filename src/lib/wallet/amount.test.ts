import { describe, expect, it } from "vitest";
import { formatUnits, formatUnitsExact } from "./amount";

const B = (n: string | number) => BigInt(n);

describe("formatUnits", () => {
  it("formats with BigInt arithmetic, grouping thousands and trimming zeros", () => {
    expect(formatUnits(B("1000000000000000000"), 18)).toBe("1");
    expect(formatUnits(B("1500000000000000000"), 18)).toBe("1.5");
    expect(formatUnits(B("1234567890123456789012"), 18)).toBe("1,234.56789");
    expect(formatUnits(B("123456789"), 6)).toBe("123.456789");
    expect(formatUnits(B(7), 0)).toBe("7");
    expect(formatUnits(B("1000000"), 0)).toBe("1,000,000");
  });
  it("keeps every digit of balances beyond 2^53 (no floating point)", () => {
    expect(formatUnits(B("123456789012345678901234567890"), 0)).toBe(
      "123,456,789,012,345,678,901,234,567,890",
    );
    expect(formatUnits(B("9007199254740993000000000000000000"), 18)).toBe("9,007,199,254,740,993");
  });
  it("truncates, never rounds up: a shown figure is never more than is held", () => {
    expect(formatUnits(B("1999999999999999999"), 18)).toBe("1.999999");
    expect(formatUnits(B("999999999999999999"), 18)).toBe("0.999999");
  });
  it("only a real zero reads 0; a tiny non-zero amount reads as less than the smallest shown step", () => {
    expect(formatUnits(B(0), 18)).toBe("0");
    expect(formatUnits(B(1), 18)).toBe("< 0.000001");
    expect(formatUnits(B("999999999999"), 18)).toBe("< 0.000001");
    expect(formatUnits(B("1000000000000"), 18)).toBe("0.000001");
    expect(formatUnits(B(1), 3)).toBe("0.001"); // exactly representable, so not "less than"
    expect(formatUnits(B(1), 9)).toBe("< 0.000001");
  });
  it("handles up to 36 decimals and refuses nonsense", () => {
    expect(formatUnits(B(10) ** B(36), 36)).toBe("1");
    expect(() => formatUnits(B(-1), 18)).toThrow(RangeError);
    expect(() => formatUnits(B(1), -1)).toThrow(RangeError);
    expect(() => formatUnits(B(1), 1.5)).toThrow(RangeError);
    expect(() => formatUnits(B(1), 256)).toThrow(RangeError);
  });
});

describe("formatUnitsExact", () => {
  it("keeps every digit, with no grouping and no trailing zeros", () => {
    expect(formatUnitsExact(B("1234567000000000000000"), 18)).toBe("1234.567");
    expect(formatUnitsExact(B("1000000000000000001"), 18)).toBe("1.000000000000000001");
    expect(formatUnitsExact(B("5000000000000000000"), 18)).toBe("5");
    expect(formatUnitsExact(B(1), 18)).toBe("0.000000000000000001");
    expect(formatUnitsExact(B(0), 18)).toBe("0");
    expect(formatUnitsExact(B("99000000000000000000000000000"), 18)).toBe("99000000000");
  });
  it("rejects invalid input", () => {
    expect(() => formatUnitsExact(B(-1), 18)).toThrow(RangeError);
    expect(() => formatUnitsExact(B(1), 256)).toThrow(RangeError);
  });
});
