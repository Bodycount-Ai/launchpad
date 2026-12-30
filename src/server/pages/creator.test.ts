import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageAccess } from "@/server/security/page-guard";

const provider = { getCreatorTokens: vi.fn(), listTokens: vi.fn() };
vi.mock("@/server/providers", () => ({ getTokenProvider: () => provider }));

import { loadCreatorTokens } from "./creator";

const access = {} as PageAccess;
const WALLET = "0x9999999999999999999999999999999999999999";
const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const C = "0x3333333333333333333333333333333333333333";
const ok = <T>(data: T, stale = false) => ({ ok: true, data, stale, fetchedAt: "now" });
const token = (address: string) => ({ address, name: "N", symbol: "S", tax: null, warnings: null });

beforeEach(() => vi.resetAllMocks());

describe("loadCreatorTokens", () => {
  it("shows only addresses the Base list matches exactly, in Clanker's order", async () => {
    provider.getCreatorTokens.mockResolvedValue(
      ok({ addresses: [A, B, C], total: 3, hasMore: false }),
    );
    provider.listTokens.mockImplementation(async ({ q }: { q: string }) => {
      if (q === A) return ok({ tokens: [token(A)] });
      // A search can match other things: a row with another address is not this token.
      if (q === B) return ok({ tokens: [token(C)] });
      return ok({ tokens: [token(C)] });
    });
    const r = await loadCreatorTokens(access, WALLET, 0);
    expect(r.ok && r.tokens.map((t) => t.address)).toEqual([A, C]);
    expect(r.ok && r.notShown).toBe(1);
    expect(r.ok && r.lookupFailed).toBe(false);
    expect(provider.listTokens).toHaveBeenCalledWith({ limit: 1, q: A });
  });
  it("counts a failed lookup as not shown and says so", async () => {
    provider.getCreatorTokens.mockResolvedValue(ok({ addresses: [A], total: 1, hasMore: false }));
    provider.listTokens.mockResolvedValue({ ok: false, error: { code: "upstream_unavailable" } });
    const r = await loadCreatorTokens(access, WALLET, 0);
    expect(r).toMatchObject({ ok: true, tokens: [], notShown: 1, lookupFailed: true });
  });
  it("passes on the creator search's failure code", async () => {
    provider.getCreatorTokens.mockResolvedValue({ ok: false, error: { code: "rate_limited" } });
    expect(await loadCreatorTokens(access, WALLET, 0)).toEqual({ ok: false, code: "rate_limited" });
  });
  it("refuses a bad wallet without asking the source", async () => {
    expect(await loadCreatorTokens(access, "nope", 0)).toEqual({
      ok: false,
      code: "invalid_request",
    });
    expect(provider.getCreatorTokens).not.toHaveBeenCalled();
  });
  it("marks the result stale when any part was stale", async () => {
    provider.getCreatorTokens.mockResolvedValue(ok({ addresses: [A], total: 1, hasMore: false }));
    provider.listTokens.mockResolvedValue(ok({ tokens: [token(A)] }, true));
    const r = await loadCreatorTokens(access, WALLET, 0);
    expect(r.ok && r.stale).toBe(true);
  });
});
