import { describe, expect, it } from "vitest";
import {
  isEvmAddress,
  normalizeAddress,
  parseBoundedInt,
  parseEnum,
  parseSearchQuery,
} from "./validation";

const ADDR = "0xCe16Ef461d88256D2D80DFD31F0D9E7a9fD59213";

describe("isEvmAddress / normalizeAddress", () => {
  it("accepts a valid address and lower-cases it", () => {
    expect(isEvmAddress(ADDR)).toBe(true);
    expect(normalizeAddress(ADDR)).toBe(ADDR.toLowerCase());
  });

  it.each([
    "",
    "0x",
    "Ce16Ef461d88256D2D80DFD31F0D9E7a9fD59213", // no prefix
    ADDR.slice(0, -1), // too short
    `${ADDR}0`, // too long
    `${ADDR.slice(0, -1)}g`, // non-hex
    `${ADDR}\n`, // trailing newline
    ` ${ADDR}`,
    `${ADDR}/../../etc/passwd`,
    "0x' OR 1=1 --",
  ])("rejects %j", (bad) => {
    expect(isEvmAddress(bad)).toBe(false);
    expect(normalizeAddress(bad)).toBeNull();
  });

  it("rejects non-strings", () => {
    for (const bad of [null, undefined, 123, {}, [ADDR]]) expect(isEvmAddress(bad)).toBe(false);
  });
});

describe("parseBoundedInt", () => {
  it("accepts plain decimals in range", () => {
    expect(parseBoundedInt("20", 1, 20)).toBe(20);
    expect(parseBoundedInt("0", 0, 20)).toBe(0);
  });

  it.each([
    "21",
    "-1",
    "1e3",
    "0x10",
    " 5",
    "5 ",
    "5.5",
    "",
    "abc",
    "99999999999",
    "٣",
    "007",
    "00",
    "01",
  ])("rejects %j", (bad) => expect(parseBoundedInt(bad, 0, 20)).toBeNull());

  it("rejects absent values", () => {
    expect(parseBoundedInt(null, 0, 20)).toBeNull();
    expect(parseBoundedInt(undefined, 0, 20)).toBeNull();
  });
});

describe("parseEnum", () => {
  const SORTS = ["market-cap", "trending"] as const;
  it("accepts only listed values", () => {
    expect(parseEnum("trending", SORTS)).toBe("trending");
    expect(parseEnum("TRENDING", SORTS)).toBeNull();
    expect(parseEnum("__proto__", SORTS)).toBeNull();
    expect(parseEnum("constructor", SORTS)).toBeNull();
    expect(parseEnum(null, SORTS)).toBeNull();
  });
});

describe("parseSearchQuery", () => {
  it("trims and accepts normal text", () => {
    expect(parseSearchQuery("  $clanker ")).toBe("$clanker");
  });
  it("rejects empty, over-long and control-character input", () => {
    expect(parseSearchQuery("   ")).toBeNull();
    expect(parseSearchQuery("a".repeat(101))).toBeNull();
    expect(parseSearchQuery(`a${String.fromCharCode(0)}b`)).toBeNull();
    expect(parseSearchQuery(`a${String.fromCharCode(10)}b`)).toBeNull();
    expect(parseSearchQuery(undefined)).toBeNull();
  });
  it("rejects hidden characters: C1 controls, bidi overrides, zero-width and tag characters", () => {
    for (const code of [0x85, 0x202e, 0x200b, 0x2060, 0x200d, 0xe0041, 0x3164, 0xfe0f]) {
      expect(parseSearchQuery(`a${String.fromCodePoint(code)}b`), code.toString(16)).toBeNull();
    }
    expect(parseSearchQuery("日本語 🎄")).toBe("日本語 🎄");
  });
});
