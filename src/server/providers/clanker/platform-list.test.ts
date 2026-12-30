import { describe, expect, it, vi } from "vitest";
import list from "./__fixtures__/list.json";
import type { ClankerHttp } from "./http";
import { CLANKER_API_INTERFACE, launchContext, mapPlatformList } from "./map";
import { BODYCOUNT_PLATFORM, createClankerProvider } from "./provider";
import { LAUNCH_SOURCE } from "@/lib/site";

// SYNTHETIC input: real recorded v5 tokens from list.json with only their "context" metadata
// replaced, so the filter can be tested on the shape seen live on 2026-12-18.
const real = list.data.filter((t) => t.type === "clanker_tax");
const withContext = (i: number, context: string | null, address?: string) => {
  const t = structuredClone(real[i]!) as Record<string, unknown> & {
    extensions: { tax: { extraMetadata: { key: string; value: string }[] } };
  };
  t.extensions.tax.extraMetadata = [
    { key: "image", value: "" },
    ...(context === null ? [] : [{ key: "context", value: context }]),
  ];
  if (address) t.contract_address = address;
  return t;
};
const ctx = (platform: string, iface = CLANKER_API_INTERFACE) =>
  JSON.stringify({ interface: iface, platform });

describe("launchContext", () => {
  it("reads the interface and platform of the context entry", () => {
    expect(launchContext(withContext(0, ctx("bodycount")))).toEqual({
      interface: "Clanker API",
      platform: "bodycount",
    });
  });
  it("is null when the context is missing, not JSON, lacks a platform or appears twice", () => {
    expect(launchContext(withContext(0, null))).toBeNull();
    expect(launchContext(withContext(0, "{not json"))).toBeNull();
    expect(launchContext(withContext(0, JSON.stringify({ interface: "Clanker API" })))).toBeNull();
    const twice = withContext(0, ctx("bodycount"));
    twice.extensions.tax.extraMetadata.push({ key: "context", value: ctx("bodycount") });
    expect(launchContext(twice)).toBeNull();
    expect(launchContext({})).toBeNull();
    expect(launchContext(null)).toBeNull();
  });
});

describe("mapPlatformList", () => {
  it("keeps only Clanker API launches whose platform matches exactly", () => {
    const raw = {
      data: [
        withContext(0, ctx("bodycount")),
        withContext(1, ctx("alp-a3b3680585")),
        withContext(0, ctx("Bodycount"), "0x2222222222222222222222222222222222222222"),
        withContext(0, ctx("bodycount", "clanker"), "0x3333333333333333333333333333333333333333"),
        withContext(1, null),
      ],
      total: 9,
    };
    const r = mapPlatformList(raw, "bodycount");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.tokens.map((t) => t.address)).toEqual([real[0]!.contract_address.toLowerCase()]);
    expect(r.data.scanned).toBe(5);
    expect(r.data.total).toBe(9);
    expect(r.data.skipped).toBe(0);
    // Tax and warnings stay on each token, as everywhere else.
    expect(r.data.tokens[0]!.tax).not.toBeNull();
    expect(r.data.tokens[0]!.warnings).not.toBeNull();
  });
  it("a page with no match is an empty list, not an error", () => {
    const r = mapPlatformList({ data: [withContext(1, ctx("other"))], total: 1 }, "bodycount");
    expect(r).toEqual({ ok: true, data: { tokens: [], scanned: 1, total: 1, skipped: 0 } });
  });
  it("fails when every matching launch fails validation (schema drift)", () => {
    const bad = withContext(0, ctx("bodycount"));
    bad.chain_id = "8453";
    expect(mapPlatformList({ data: [bad] }, "bodycount")).toEqual({ ok: false });
  });
  it("fails on a malformed envelope", () => {
    expect(mapPlatformList({ tokens: [] }, "bodycount")).toEqual({ ok: false });
  });
});

describe("listBodycountLaunches", () => {
  it("uses the same platform the launch flow sends", () => {
    expect(BODYCOUNT_PLATFORM).toBe(LAUNCH_SOURCE);
  });
  it("asks for Clanker API launches on Base and filters to Bodycount", async () => {
    const getJson = vi.fn(async () => ({
      ok: true as const,
      json: { data: [withContext(0, ctx("bodycount")), withContext(1, ctx("x"))], total: 2 },
    }));
    const provider = createClankerProvider({ getJson } as unknown as ClankerHttp);
    const r = await provider.listBodycountLaunches(20);
    expect(getJson).toHaveBeenCalledWith("/api/tokens", {
      chainId: 8453,
      limit: 20,
      includeMarket: true,
      socialInterface: "Clanker API",
      offset: 20,
    });
    expect(r.ok && r.data.tokens.length).toBe(1);
    await provider.listBodycountLaunches(20); // cached
    expect(getJson).toHaveBeenCalledTimes(1);
  });
  it.each([-20, 7, 1.5, 1020])("refuses offset %s without asking the source", async (offset) => {
    const getJson = vi.fn();
    const provider = createClankerProvider({ getJson } as unknown as ClankerHttp);
    expect(await provider.listBodycountLaunches(offset)).toEqual({
      ok: false,
      error: { code: "invalid_request" },
    });
    expect(getJson).not.toHaveBeenCalled();
  });
});
