import { describe, expect, it } from "vitest";
import {
  UNAVAILABLE,
  ageMinutes,
  formatAge,
  formatAmount,
  formatSignedUsd,
  formatCount,
  formatPercent,
  formatPrice,
  formatRate,
  formatUsd,
  isOutdated,
  shortAddress,
} from "./format";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

describe("missing values are always 'Unavailable', never 0 or blank", () => {
  it.each([formatUsd, formatPrice, formatPercent, formatRate, formatCount])("%o", (fn) => {
    for (const v of [null, undefined, NaN, Infinity, -Infinity])
      expect(fn(v as never)).toBe(UNAVAILABLE);
  });
  it("a real zero is shown as zero", () => {
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatPrice(0)).toBe("$0.00");
    expect(formatPercent(0)).toBe("0.00%");
    expect(formatCount(0)).toBe("0");
  });
});

describe("number formats", () => {
  it("compacts large USD amounts", () => {
    expect(formatUsd(7_930_064.27)).toBe("$7.93M");
    expect(formatUsd(1_948)).toBe("$1.95K");
    expect(formatUsd(456.789)).toBe("$456.79");
  });
  it("shows tiny prices with significant digits, not as 0 or scientific notation", () => {
    expect(formatPrice(0.000004301604)).toBe("$0.0000043");
    expect(formatPrice(0.0000793)).toBe("$0.0000793");
    expect(formatPrice(1.2345)).toBe("$1.23");
    expect(formatPrice(4.30160444364e-6)).not.toMatch(/e/i);
  });
  it("signs percentages and never prints -0", () => {
    expect(formatPercent(474.5607)).toBe("+474.56%");
    expect(formatPercent(-6.646)).toBe("-6.65%");
    expect(formatPercent(-0.0001)).toBe("0.00%");
    expect(formatPercent(0.28837)).toBe("+0.29%");
  });
  it("formats tax rates", () => {
    expect(formatRate(3)).toBe("3%");
    expect(formatRate(1.5)).toBe("1.5%");
    expect(formatRate(4)).toBe("4%");
  });
  it("groups counts", () => expect(formatCount(2316)).toBe("2,316"));
});

describe("age and freshness", () => {
  it("formats ages", () => {
    expect(formatAge(ago(0), NOW)).toBe("just now");
    expect(formatAge(ago(5), NOW)).toBe("5 min ago");
    expect(formatAge(ago(180), NOW)).toBe("3 h ago");
    expect(formatAge(ago(60 * 48), NOW)).toBe("2 d ago");
  });
  it("reports unknown for missing or invalid dates", () => {
    for (const v of [null, undefined, "", "not a date"])
      expect(formatAge(v, NOW)).toBe("age unknown");
  });
  it("never reports a negative age for a timestamp slightly in the future", () => {
    expect(ageMinutes(new Date(NOW + 60_000).toISOString(), NOW)).toBe(0);
  });
  it("flags data older than the 20 minute window, and unknown age, as outdated", () => {
    expect(isOutdated(ago(19), NOW)).toBe(false);
    expect(isOutdated(ago(20), NOW)).toBe(false);
    expect(isOutdated(ago(21), NOW)).toBe(true);
    expect(isOutdated(null, NOW)).toBe(true);
  });
});

describe("formatAmount", () => {
  it("formats whole, fractional, tiny, huge and missing amounts", () => {
    expect(formatAmount(1234567.89)).toBe("1,234,568");
    expect(formatAmount(12.3456)).toBe("12.35");
    expect(formatAmount(0.012345)).toBe("0.0123");
    expect(formatAmount(0)).toBe("0");
    expect(formatAmount(1e-15)).toBe("1.00e-15");
    expect(formatAmount(2e16)).toBe("2.00e+16");
    for (const v of [null, undefined, NaN, Infinity, -1])
      expect(formatAmount(v as never)).toBe(UNAVAILABLE);
  });
});

describe("formatSignedUsd", () => {
  it("signs positive and negative amounts, leaves zero plain, and never turns missing into zero", () => {
    expect(formatSignedUsd(4.527)).toBe("+$4.53");
    expect(formatSignedUsd(-5.09586775)).toBe("-$5.10");
    expect(formatSignedUsd(-1813.47)).toBe("-$1.81K");
    expect(formatSignedUsd(0)).toBe("$0.00");
    for (const v of [null, undefined, NaN, Infinity]) expect(formatSignedUsd(v)).toBe(UNAVAILABLE);
  });
});

describe("shortAddress", () => {
  it("shortens valid addresses and returns nothing for anything else", () => {
    expect(shortAddress("0x680BC6ed5c7222E2f29bdBc87f8E8f3400D8Ce04")).toBe("0x680B…Ce04");
    expect(shortAddress("<script>")).toBe("");
    expect(shortAddress("0x123")).toBe("");
  });
});
