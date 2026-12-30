import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: vi.fn().mockResolvedValue(undefined) }));
const getSellPreview = vi.fn();
vi.mock("@/server/trade", async () => {
  // the real sender rules (pure), a mocked engine
  const { senderIsAllowed } =
    await vi.importActual<typeof import("@/server/trade/swap")>("@/server/trade/swap");
  return {
    getSellPreview: (...a: unknown[]) => getSellPreview(...a),
    senderIsAllowed,
  };
});

import { GET } from "./route";

const ADDR = "0xD08ff437A674571D7661a0D8aE9E324a6725cccC";
const SENDER = "0x00000000000000000000000000000000deadbeef";
const AMOUNT = "5000000000000000000000";
let client = 0;
const call = (path: string, init?: RequestInit) =>
  GET(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: { "x-real-ip": `198.51.100.${++client % 250}`, ...init?.headers },
    }),
  );
const url = (q = `amountIn=${AMOUNT}&sender=${SENDER}`) => `/api/tokens/${ADDR}/sell-preview?${q}`;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TRUSTED_PROXY_HEADER", "x-real-ip");
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/tokens/[address]/sell-preview", () => {
  it("asks the engine with the lower-cased token, exact token units, 1% slippage and the sender", async () => {
    getSellPreview.mockResolvedValue({ status: "sell_previewed" });
    const res = await call(url());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe("sell_previewed");
    expect(typeof body.fetchedAt).toBe("string");
    expect(getSellPreview).toHaveBeenCalledWith(ADDR.toLowerCase(), BigInt(AMOUNT), 100, SENDER);
  });

  it("passes slippage up to the 3% maximum through", async () => {
    getSellPreview.mockResolvedValue({ status: "sell_previewed" });
    await call(url(`amountIn=${AMOUNT}&slippageBps=300&sender=${SENDER}`));
    expect(getSellPreview).toHaveBeenCalledWith(ADDR.toLowerCase(), BigInt(AMOUNT), 300, SENDER);
  });

  it("never lets a response be cached", async () => {
    getSellPreview.mockResolvedValue({ status: "sell_previewed" });
    expect((await call(url())).headers.get("Cache-Control")).toBe("no-store");
    getSellPreview.mockResolvedValue({ status: "unverifiable", reason: "simulation_failed" });
    expect((await call(url())).headers.get("Cache-Control")).toBe("no-store");
    expect((await call(url("amountIn=0"))).headers.get("Cache-Control")).toBe("no-store");
  });

  it.each([
    [{ status: "refused", side: "sell", reasons: ["tax_too_high"] }],
    [{ status: "unsupported", reason: "dividend_tracker" }],
  ])("returns %j as 200", async (result) => {
    getSellPreview.mockResolvedValue(result);
    const res = await call(url());
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual(result);
  });

  it.each(["simulation_failed", "simulation_mismatch", "quote_expired", "registry_mismatch"])(
    "returns unverifiable (%s) as 503, never as success",
    async (reason) => {
      getSellPreview.mockResolvedValue({ status: "unverifiable", reason });
      const res = await call(url());
      expect(res.status).toBe(503);
      expect(res.headers.get("Retry-After")).toBe("5");
      expect(await res.json()).toEqual({ error: "unverifiable", reason, retryAfter: 5 });
    },
  );

  it("tells a busy server's callers to retry sooner", async () => {
    getSellPreview.mockResolvedValue({ status: "unverifiable", reason: "busy" });
    expect((await call(url())).headers.get("Retry-After")).toBe("2");
  });

  it.each([
    ["no sender", `amountIn=${AMOUNT}`],
    ["the zero address", `amountIn=${AMOUNT}&sender=0x${"0".repeat(40)}`],
    ["the token as sender", `amountIn=${AMOUNT}&sender=${ADDR}`],
    [
      "the router as sender",
      `amountIn=${AMOUNT}&sender=0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40`,
    ],
    ["a repeated sender", `amountIn=${AMOUNT}&sender=${SENDER}&sender=${SENDER}`],
    ["no amount", `sender=${SENDER}`],
    ["a zero amount", `amountIn=0&sender=${SENDER}`],
    ["a decimal amount", `amountIn=1.5&sender=${SENDER}`],
    ["slippage below 10", `amountIn=${AMOUNT}&slippageBps=9&sender=${SENDER}`],
    ["slippage above 3%", `amountIn=${AMOUNT}&slippageBps=301&sender=${SENDER}`],
    ["an unknown router parameter", `amountIn=${AMOUNT}&sender=${SENDER}&router=0x1`],
    ["a recipient parameter", `amountIn=${AMOUNT}&sender=${SENDER}&recipient=0x1`],
    ["a permit parameter", `amountIn=${AMOUNT}&sender=${SENDER}&permit=0x`],
  ])("rejects %s without calling the engine", async (_n, q) => {
    const res = await call(url(q));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
    expect(getSellPreview).not.toHaveBeenCalled();
  });

  it("rejects a bad token address", async () => {
    const path = `/api/tokens/not-an-address/sell-preview?amountIn=${AMOUNT}&sender=${SENDER}`;
    expect((await call(path)).status).toBe(400);
    expect(getSellPreview).not.toHaveBeenCalled();
  });

  it("does not leak internals when the engine throws", async () => {
    getSellPreview.mockRejectedValue(new Error("secret https://rpc.example/key"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call(url());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });

  it("is rate limited to 6 a minute per client", async () => {
    getSellPreview.mockResolvedValue({
      status: "refused",
      side: "sell",
      reasons: ["tax_too_high"],
    });
    const headers = { "x-real-ip": "203.0.113.81" };
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await call(url(), { headers })).status);
    expect(statuses.slice(0, 6).every((s) => s === 200)).toBe(true);
    expect(statuses[6]).toBe(429);
  });
});
