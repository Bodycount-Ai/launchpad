import { describe, expect, it } from "vitest";
import {
  TAX_BOUNDS_PERCENT,
  V5_LAUNCH_TYPE,
  WARNING_TAG_MEANINGS,
  taxFacts,
  warningFacts,
} from "./risk-facts";

describe("taxFacts", () => {
  it("reports the source's rates unchanged, within the documented bounds", () => {
    expect(taxFacts("clanker_tax", { buyPercent: 3, sellPercent: 4 })).toEqual({
      kind: "reported",
      buyPercent: 3,
      sellPercent: 4,
      buyOutsideBounds: false,
      sellOutsideBounds: false,
    });
  });
  it("treats the bounds as inclusive and flags each side separately, still reporting the value", () => {
    const edge = taxFacts("clanker_tax", {
      buyPercent: TAX_BOUNDS_PERCENT.min,
      sellPercent: TAX_BOUNDS_PERCENT.max,
    });
    expect(edge).toMatchObject({ buyOutsideBounds: false, sellOutsideBounds: false });
    expect(taxFacts("clanker_tax", { buyPercent: 0.5, sellPercent: 10 })).toMatchObject({
      buyPercent: 0.5,
      buyOutsideBounds: true,
      sellOutsideBounds: false,
    });
    expect(taxFacts("clanker_tax", { buyPercent: 5, sellPercent: 10.01 })).toMatchObject({
      sellOutsideBounds: true,
    });
    expect(taxFacts("clanker_tax", { buyPercent: 0, sellPercent: 0 })).toMatchObject({
      kind: "reported",
      buyOutsideBounds: true,
      sellOutsideBounds: true,
    });
  });
  it("a v5 token with no tax data is 'missing', not 'no tax'", () => {
    expect(taxFacts(V5_LAUNCH_TYPE, null)).toEqual({ kind: "missing_v5" });
  });
  it("other launch types are 'not reported' and keep their type", () => {
    for (const t of ["clanker_v4", "clanker_v3_1", "clanker_v3", "proxy", "something_new", ""]) {
      expect(taxFacts(t, null)).toEqual({ kind: "not_reported", launchType: t });
    }
  });
  it("tax data on another launch type is still reported as given (the source decides)", () => {
    expect(taxFacts("clanker_v4", { buyPercent: 2, sellPercent: 2 }).kind).toBe("reported");
  });
});

describe("warningFacts", () => {
  it("null is unavailable and an empty list is 'none': different states", () => {
    expect(warningFacts(null)).toEqual({ kind: "unavailable" });
    expect(warningFacts([])).toEqual({ kind: "none" });
  });
  it("attaches Clanker's documented meaning to each of the four documented tags", () => {
    expect([...WARNING_TAG_MEANINGS.keys()]).toEqual([
      "UNUSUAL_TICK",
      "UNUSUAL_PAIR_ADDRESS",
      "MISSING_POOL_CONFIG",
      "UNUSUAL_POSITIONS",
    ]);
    const f = warningFacts([...WARNING_TAG_MEANINGS.keys()]);
    expect(f.kind === "tags" && f.unknownCount).toBe(0);
    expect(f.kind === "tags" && f.items.every((i) => i.meaning && i.meaning.length > 10)).toBe(
      true,
    );
  });
  it("keeps unknown tags as reported with no meaning, and counts them", () => {
    const f = warningFacts(["UNUSUAL_TICK", "BRAND_NEW_TAG"]);
    expect(f).toMatchObject({ kind: "tags", unknownCount: 1 });
    expect(f.kind === "tags" && f.items[1]).toEqual({ tag: "BRAND_NEW_TAG", meaning: null });
  });
  it("matching is exact: other cases or spellings are unknown, never guessed", () => {
    for (const t of ["unusual_tick", "UNUSUAL_TICK ", "UNUSUAL-TICK", "Unusual_Tick"]) {
      const f = warningFacts([t]);
      expect(f.kind === "tags" && f.items[0].meaning).toBeNull();
    }
  });
  it("prototype-ish tag names are unknown tags, not lookups into Object", () => {
    for (const t of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      const f = warningFacts([t]);
      expect(f.kind === "tags" && f.items[0]).toEqual({ tag: t, meaning: null });
    }
  });
  it("shows a repeated tag once, in first-seen order", () => {
    const f = warningFacts(["B_TAG", "UNUSUAL_TICK", "B_TAG"]);
    expect(f.kind === "tags" && f.items.map((i) => i.tag)).toEqual(["B_TAG", "UNUSUAL_TICK"]);
  });
});
