import { describe, expect, it, vi } from "vitest";
import list from "./__fixtures__/list.json";
import { createFixtureFetch } from "./fixture-fetch";
import { createClankerHttp } from "./http";
import { createClankerProvider } from "./provider";

vi.mock("server-only", () => ({}));

const provider = () => createClankerProvider(createClankerHttp({ fetch: createFixtureFetch() }));
const first = list.data[0]!.contract_address;
const last = list.data[list.data.length - 1]!.contract_address;

describe("fixture-backed provider (runs the real client, validation and mapping)", () => {
  it("lists the recorded tokens, with tax and warnings mapped", async () => {
    const r = await provider().listTokens({ limit: 20 });
    expect(r.ok && r.data.tokens.map((t) => t.address)).toEqual(
      list.data.map((t) => t.contract_address.toLowerCase()),
    );
    expect(r.ok && r.data.tokens.some((t) => t.tax !== null)).toBe(true);
  });

  it("returns trending", async () => {
    const r = await provider().getTrending();
    expect(r.ok && r.data.entries.length).toBeGreaterThan(0);
  });

  it("an address search returns only the exact recorded token", async () => {
    const r = await provider().listTokens({ limit: 1, q: first });
    expect(r.ok && r.data.tokens.map((t) => t.address)).toEqual([first.toLowerCase()]);
  });

  it("an unknown valid address is not_found for market, and empty for search", async () => {
    const unknown = "0x1111111111111111111111111111111111111111";
    const m = await provider().getMarket(unknown);
    expect(!m.ok && m.error.code).toBe("not_found");
    const s = await provider().listTokens({ limit: 1, q: unknown });
    expect(s.ok && s.data.tokens).toEqual([]);
  });

  it("serves the recorded market, and the recorded empty market for the last token", async () => {
    const p = provider();
    const a = await p.getMarket(first);
    expect(a.ok && a.data.market?.priceUsd).toBeGreaterThan(0);
    const b = await p.getMarket(last);
    expect(b.ok && b.data.market).toBeNull();
  });

  it("refuses any other host", async () => {
    const res = await createFixtureFetch()("https://example.com/api/tokens");
    expect(res.status).toBe(500);
  });

  it("honours offset and limit by slicing the recorded rows, with no further cursor", async () => {
    const r = await provider().listTokens({ limit: 2, offset: 2 });
    expect(r.ok && r.data.tokens.map((t) => t.address)).toEqual(
      list.data.slice(2, 4).map((t) => t.contract_address.toLowerCase()),
    );
    expect(r.ok && r.data.nextCursor).toBeNull();
  });

  const TE = "0xa4ccdeaeb02e574aaf89eb39bca73169327dcccc";
  const BLUE = "0xa11e8702ffa9067b2655ebaa695593ee9ff0cccc";
  const POOL = "0x3c01d63bec8ea9611e449ccbbb4f5bad6e1f2abaac23dc2d1eb33700c236ce8e";

  it("serves recorded holders, including the 'disabled' edge case", async () => {
    const te = await provider().getHolders(TE);
    expect(te.ok && te.data.status).toBe("enabled");
    const blue = await provider().getHolders(BLUE);
    expect(blue.ok && blue.data).toMatchObject({ status: "disabled", count: null, holders: [] });
  });
  it("pages recorded trades with the issued cursor, and BLUE has none", async () => {
    const p = provider();
    const first = await p.getTrades(TE);
    expect(first.ok && first.data.nextCursor).toBeTruthy();
    const second = await p.getTrades(TE, first.ok ? first.data.nextCursor! : undefined);
    expect(second.ok && second.data.nextCursor).toBeNull();
    const blue = await p.getTrades(BLUE);
    expect(blue.ok && blue.data).toEqual({ available: true, trades: [], nextCursor: null });
  });
  it("serves recorded candles for 60 and 1D, and not_found for an unrecorded resolution", async () => {
    const p = provider();
    const h = await p.getCandles({ token: TE, pool: POOL, resolution: "60", countback: 10 });
    expect(h.ok && h.data.candles).toHaveLength(10);
    const d = await p.getCandles({ token: TE, pool: POOL, resolution: "1D", countback: 5 });
    expect(d.ok && d.data.candles.length).toBe(5);
    const m = await p.getCandles({ token: TE, pool: POOL, resolution: "5", countback: 5 });
    expect(m).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
  it("unrecorded tokens are not_found for holders, trades and candles", async () => {
    const p = provider();
    const other = "0x1111111111111111111111111111111111111111";
    expect(await p.getHolders(other)).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await p.getTrades(other)).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(
      await p.getCandles({ token: other, pool: POOL, resolution: "60", countback: 5 }),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});
