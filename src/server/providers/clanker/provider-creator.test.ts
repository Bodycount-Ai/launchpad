import { describe, expect, it, vi } from "vitest";
import type { ClankerHttp } from "./http";
import { mapCreatorTokens } from "./map";
import { createClankerProvider } from "./provider";

type Response = Awaited<ReturnType<ClankerHttp["getJson"]>>;
const okJson = (json: unknown): Response => ({ ok: true, json });
const WALLET = "0xAbCdEf0000000000000000000000000000000001";
const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";

function setup(...responses: Response[]) {
  const queue = [...responses];
  const getJson = vi.fn(async (...args: [string, Record<string, unknown>?]) => {
    void args;
    return queue.shift() ?? ({ ok: false, code: "upstream_unavailable" } as Response);
  });
  return { provider: createClankerProvider({ getJson } as unknown as ClankerHttp), getJson };
}

describe("mapCreatorTokens", () => {
  it("keeps only documented fields, lower-cases and de-duplicates addresses in order", () => {
    const r = mapCreatorTokens({
      tokens: [
        { contract_address: B.toUpperCase().replace("0X", "0x"), name: "x", trustStatus: {} },
        { contract_address: A },
        { contract_address: B },
      ],
      users: [{ fid: 1 }],
      total: 3,
      hasMore: false,
    });
    expect(r).toEqual({ ok: true, data: { addresses: [B, A], total: 3, hasMore: false } });
  });
  it("treats a missing total as unknown and a missing hasMore as no more", () => {
    expect(mapCreatorTokens({ tokens: [] })).toEqual({
      ok: true,
      data: { addresses: [], total: null, hasMore: false },
    });
  });
  it.each([
    [{}],
    [{ tokens: [{ contract_address: "0x12" }] }],
    [{ tokens: "nope" }],
    [{ tokens: [], hasMore: "yes" }],
  ])("refuses a malformed answer %#", (raw) => {
    expect(mapCreatorTokens(raw)).toEqual({ ok: false });
  });
});

describe("getCreatorTokens", () => {
  it("asks the documented creator search for one page, newest first", async () => {
    const { provider, getJson } = setup(
      okJson({ tokens: [{ contract_address: A }], hasMore: true }),
    );
    const r = await provider.getCreatorTokens(WALLET, 10);
    expect(r.ok && r.data).toEqual({ addresses: [A], total: null, hasMore: true });
    expect(getJson).toHaveBeenCalledWith("/api/search-creator", {
      q: WALLET.toLowerCase(),
      limit: 10,
      offset: 10,
      sort: "desc",
    });
  });
  it("caches a page per wallet and offset", async () => {
    const { provider, getJson } = setup(okJson({ tokens: [] }), okJson({ tokens: [] }));
    await provider.getCreatorTokens(WALLET, 0);
    await provider.getCreatorTokens(WALLET.toLowerCase(), 0);
    expect(getJson).toHaveBeenCalledTimes(1);
    expect(getJson.mock.calls[0][1]).toMatchObject({ offset: undefined });
  });
  it.each([
    ["not an address", "bob", 0],
    ["a negative offset", WALLET, -10],
    ["an offset off the page grid", WALLET, 5],
    ["an offset past the cap", WALLET, 210],
    ["a fractional offset", WALLET, 10.5],
  ])("refuses %s without a request", async (_label, wallet, offset) => {
    const { provider, getJson } = setup();
    const r = await provider.getCreatorTokens(wallet, offset);
    expect(r).toEqual({ ok: false, error: { code: "invalid_request" } });
    expect(getJson).not.toHaveBeenCalled();
  });
  it("reports a malformed answer as invalid_upstream", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { provider } = setup(okJson({ tokens: [{ contract_address: 5 }] }));
    const r = await provider.getCreatorTokens(WALLET, 0);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe("invalid_upstream");
    err.mockRestore();
  });
});
