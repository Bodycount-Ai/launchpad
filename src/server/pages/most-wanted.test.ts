import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Token } from "@/server/providers/types";

const loadDiscover = vi.fn();
const loadLaunches = vi.fn();
vi.mock("./discover", async (orig) => ({
  ...(await orig<typeof import("./discover")>()),
  loadDiscover: (...a: unknown[]) => loadDiscover(...a),
}));
vi.mock("./launches", () => ({ loadLaunches: (...a: unknown[]) => loadLaunches(...a) }));

const { loadMostWanted, MOST_WANTED_SIZE } = await import("./most-wanted");

const NOW = Date.parse("2026-12-28T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
let n = 0;
function tok(holders: number | null, ageDays: number | null, address?: string): Token {
  n += 1;
  return {
    address: address ?? `0x${n.toString(16).padStart(40, "0")}`,
    name: `Coin ${n}`,
    symbol: `C${n}`,
    imageUrl: null,
    chainId: 8453,
    launchType: "clanker_tax",
    pair: "WETH",
    deployedAt: ageDays === null ? null : new Date(NOW - ageDays * DAY).toISOString(),
    poolAddress: null,
    tax: { buyPercent: 1, sellPercent: 1 },
    warnings: [],
    market:
      holders === null
        ? null
        : ({ holders, marketCapUsd: 1, updatedAt: null } as unknown as Token["market"]),
  } as Token;
}
const list = (tokens: Token[], fetchedAt = NOW) => ({
  ok: true,
  data: { rows: tokens.map((token) => ({ token })) },
  stale: false,
  fetchedAt,
});
const access = {} as never;

beforeEach(() => {
  loadDiscover.mockReset();
  loadLaunches.mockReset();
});

describe("loadMostWanted", () => {
  it("ranks coins from the last 7 days by body count, highest first, and marks Bodycount launches", async () => {
    const a = tok(10, 1);
    const b = tok(300, 2);
    const c = tok(50, 6.9);
    const here = tok(120, 0.5);
    loadDiscover
      .mockResolvedValueOnce(list([a, b]))
      .mockResolvedValueOnce(list([c, b]))
      .mockResolvedValueOnce(list([]));
    loadLaunches.mockResolvedValue({
      ok: true,
      data: { tokens: [here] },
      stale: false,
      fetchedAt: NOW - 5000,
    });
    const r = await loadMostWanted(access, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.rows.map((x) => x.holders)).toEqual([300, 120, 50, 10]);
    expect(r.value.rows.map((x) => x.launchedHere)).toEqual([false, true, false, false]);
    expect(r.value.fetchedAt).toBe(NOW - 5000);
  });

  it("leaves out older coins, future dates and coins with no reported body count or launch time", async () => {
    loadDiscover.mockResolvedValue(
      list([tok(999, 8), tok(5, -1), tok(null, 1), tok(40, null), tok(7, 3)]),
    );
    loadLaunches.mockResolvedValue({ ok: false, error: { code: "upstream_unavailable" } });
    const r = await loadMostWanted(access, NOW);
    expect(r.ok && r.value.rows.map((x) => x.holders)).toEqual([7]);
  });

  it("keeps at most the board size", async () => {
    loadDiscover.mockResolvedValue(list(Array.from({ length: 40 }, (_, i) => tok(i, 1))));
    loadLaunches.mockResolvedValue({
      ok: true,
      data: { tokens: [] },
      stale: false,
      fetchedAt: NOW,
    });
    const r = await loadMostWanted(access, NOW);
    expect(r.ok && r.value.rows).toHaveLength(MOST_WANTED_SIZE);
    expect(r.ok && r.value.rows[0]!.holders).toBe(39);
  });

  it("fails when every list failed, and says stale when any list was stale", async () => {
    loadDiscover.mockResolvedValue({ ok: false, error: { code: "rate_limited" } });
    loadLaunches.mockResolvedValue({ ok: false, error: { code: "rate_limited" } });
    expect(await loadMostWanted(access, NOW)).toEqual({ ok: false });
    loadDiscover.mockResolvedValue({ ...list([tok(3, 1)]), stale: true });
    loadLaunches.mockResolvedValue({
      ok: true,
      data: { tokens: [] },
      stale: false,
      fetchedAt: NOW,
    });
    const r = await loadMostWanted(access, NOW);
    expect(r.ok && r.value.stale).toBe(true);
  });
});
