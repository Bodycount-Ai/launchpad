import { describe, expect, it, vi } from "vitest";
import {
  TOKEN_TABS,
  chartHref,
  parseTokenQuery,
  tokenHref,
  tradersHref,
  tradesHref,
} from "./token-query";

vi.mock("server-only", () => ({}));

describe("parseTokenQuery", () => {
  it("no parameters means the default tab", () => {
    expect(parseTokenQuery({})).toEqual({ ok: true, value: { tab: "overview" } });
    expect(parseTokenQuery({ tab: "" })).toEqual({ ok: true, value: { tab: "overview" } });
    expect(parseTokenQuery({ tab: "overview" })).toEqual({ ok: true, value: { tab: "overview" } });
  });
  it.each([
    [{ tab: "orders" }], // not built yet
    [{ tab: "Overview" }],
    [{ tab: "overview " }],
    [{ tab: ["overview", "overview"] }],
    [{ foo: "bar" }],
    [{ tab: "overview", view: "x" }],
    [{ cursor: "abc" }],
    [{ tab: undefined, extra: undefined }],
  ])("rejects %j", (sp) => {
    expect(parseTokenQuery(sp as never).ok).toBe(false);
  });
  it("accepts a cursor only on the trades tab, and only in the cursor format", () => {
    expect(parseTokenQuery({ tab: "trades", cursor: "eyJ4IjoxfQ==" })).toEqual({
      ok: true,
      value: { tab: "trades", cursor: "eyJ4IjoxfQ==" },
    });
    expect(parseTokenQuery({ tab: "trades" })).toEqual({ ok: true, value: { tab: "trades" } });
    for (const sp of [
      { tab: "trades", cursor: "" },
      { tab: "trades", cursor: "a b" },
      { tab: "trades", cursor: "<script>" },
      { tab: "trades", cursor: "a".repeat(2049) },
      { tab: "trades", cursor: ["a", "b"] },
      { tab: "holders", cursor: "abc" },
      { tab: "overview", cursor: "abc" },
    ]) {
      expect(parseTokenQuery(sp as never).ok).toBe(false);
    }
    expect(parseTokenQuery({ tab: "trades", cursor: "a".repeat(2048) }).ok).toBe(true);
  });
  it("accepts a tab only once the stage that builds it adds it to the list", () => {
    expect(parseTokenQuery({ tab: "orders" }, [...TOKEN_TABS, "orders"])).toEqual({
      ok: true,
      value: { tab: "orders" },
    });
  });
});

describe("tokenHref", () => {
  const a = "0x" + "ab".repeat(20);
  it("leaves the default tab out", () => {
    expect(tokenHref(a)).toBe(`/token/${a}`);
    expect(tokenHref(a, "overview")).toBe(`/token/${a}`);
    expect(tokenHref(a, "orders")).toBe(`/token/${a}?tab=orders`);
  });
});

describe("tradesHref", () => {
  const a = "0x" + "ab".repeat(20);
  it("builds the newest-page link without a cursor and encodes a cursor", () => {
    expect(tradesHref(a)).toBe(`/token/${a}?tab=trades`);
    expect(tradesHref(a, "ab+/=")).toBe(`/token/${a}?tab=trades&cursor=ab%2B%2F%3D`);
  });
});

describe("chart timeframe parameter", () => {
  it("defaults to 1h and accepts exactly the six allowlisted timeframes", () => {
    expect(parseTokenQuery({ tab: "chart" })).toEqual({
      ok: true,
      value: { tab: "chart", tf: "60" },
    });
    for (const tf of ["1", "5", "15", "60", "240", "1D"]) {
      expect(parseTokenQuery({ tab: "chart", tf })).toEqual({
        ok: true,
        value: { tab: "chart", tf },
      });
    }
  });
  it.each([
    [{ tab: "chart", tf: "1d" }],
    [{ tab: "chart", tf: "1H" }],
    [{ tab: "chart", tf: "60 " }],
    [{ tab: "chart", tf: "060" }],
    [{ tab: "chart", tf: "" }],
    [{ tab: "chart", tf: "999999" }],
    [{ tab: "chart", tf: "<script>" }],
    [{ tab: "chart", tf: ["60", "5"] }],
    [{ tab: "chart", tf: "60", cursor: "abc" }],
    [{ tab: "trades", tf: "60" }],
    [{ tab: "holders", tf: "60" }],
    [{ tf: "60" }],
  ])("rejects %j", (sp) => {
    expect(parseTokenQuery(sp as never).ok).toBe(false);
  });
  it("chartHref leaves the default timeframe out", () => {
    const a = "0x" + "ab".repeat(20);
    expect(chartHref(a)).toBe(`/token/${a}?tab=chart`);
    expect(chartHref(a, "60")).toBe(`/token/${a}?tab=chart`);
    expect(chartHref(a, "1D")).toBe(`/token/${a}?tab=chart&tf=1D`);
  });
});

describe("top traders period and sort parameters", () => {
  it("default to the last 24 hours by volume, and accept exactly the allowlisted values", () => {
    expect(parseTokenQuery({ tab: "traders" })).toEqual({
      ok: true,
      value: { tab: "traders", period: "day", sort: "volume" },
    });
    for (const period of ["day", "week", "month"]) {
      for (const sort of ["volume", "profit", "loss"]) {
        expect(parseTokenQuery({ tab: "traders", period, sort })).toEqual({
          ok: true,
          value: { tab: "traders", period, sort },
        });
      }
    }
    expect(parseTokenQuery({ tab: "traders", sort: "loss" })).toEqual({
      ok: true,
      value: { tab: "traders", period: "day", sort: "loss" },
    });
  });
  it.each([
    [{ tab: "traders", period: "Day" }],
    [{ tab: "traders", period: "7d" }],
    [{ tab: "traders", period: "" }],
    [{ tab: "traders", period: "day " }],
    [{ tab: "traders", period: ["day", "week"] }],
    [{ tab: "traders", sort: "best" }],
    [{ tab: "traders", sort: "" }],
    [{ tab: "traders", sort: "Volume" }],
    [{ tab: "traders", sort: "<script>" }],
    [{ tab: "traders", cursor: "abc" }],
    [{ tab: "traders", tf: "60" }],
    [{ tab: "holders", period: "day" }],
    [{ tab: "trades", sort: "volume" }],
    [{ tab: "chart", period: "week" }],
    [{ period: "day" }],
    [{ sort: "volume" }],
  ])("rejects %j", (sp) => {
    expect(parseTokenQuery(sp as never).ok).toBe(false);
  });
  it("the chart and trades parameters stay refused on the traders tab and vice versa", () => {
    expect(parseTokenQuery({ tab: "chart", tf: "60" }).ok).toBe(true);
    expect(parseTokenQuery({ tab: "trades", cursor: "abc" }).ok).toBe(true);
  });
  it("tradersHref leaves defaults out and keeps the other choice", () => {
    const a = "0x" + "ab".repeat(20);
    expect(tradersHref(a)).toBe(`/token/${a}?tab=traders`);
    expect(tradersHref(a, "day", "volume")).toBe(`/token/${a}?tab=traders`);
    expect(tradersHref(a, "week")).toBe(`/token/${a}?tab=traders&period=week`);
    expect(tradersHref(a, "day", "loss")).toBe(`/token/${a}?tab=traders&sort=loss`);
    expect(tradersHref(a, "month", "profit")).toBe(
      `/token/${a}?tab=traders&period=month&sort=profit`,
    );
  });
});
