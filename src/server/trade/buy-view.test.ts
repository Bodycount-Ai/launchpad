import { describe, expect, it } from "vitest";
import {
  BUY_DEADLINE_SECONDS,
  BUY_MAX_VALID_SECONDS,
  BUY_SLIPPAGE_DEFAULT_BPS,
  BUY_SLIPPAGE_MAX_BPS,
  parsePreparedBuy,
  parseTxStatus,
} from "@/lib/trade/buy-view";
import { SEND_DEADLINE_SECONDS, SEND_SLIPPAGE_MAX_BPS, SLIPPAGE_DEFAULT_BPS } from "./config";
import { QUOTE_TTL_SECONDS } from "./quote";
import { SENDER, fixture, okEngine } from "./__testing__/swap-world";

/**
 * Phase 4.5b PR A: the browser's checks (src/lib/trade/buy-view.ts) accept exactly what the server
 * prepares for a send, and nothing that differs from the request in any word that matters.
 */
const FORK = 31337;
const TOKEN = fixture.token.toLowerCase();
const AMOUNT = "10000000000000000";
const identity = {
  token: TOKEN,
  amountIn: AMOUNT,
  slippageBps: 100,
  sender: SENDER.toLowerCase(),
  chainId: FORK,
};

async function prepared(): Promise<Record<string, unknown>> {
  const r = await okEngine().run({ purpose: "send" });
  if (r.status !== "simulated") throw new Error("not simulated");
  // as it crosses the wire: JSON
  return JSON.parse(JSON.stringify({ ...r, status: "prepared", chainId: FORK, network: "fork" }));
}

const flip = (data: string, word: number) => {
  const at = 10 + word * 64 + 63;
  return `${data.slice(0, at)}${data[at] === "0" ? "1" : "0"}${data.slice(at + 1)}`;
};

describe("browser and server agree on the D2 limits", () => {
  it("same numbers on both sides", () => {
    expect(BUY_SLIPPAGE_MAX_BPS).toBe(SEND_SLIPPAGE_MAX_BPS);
    expect(BUY_SLIPPAGE_DEFAULT_BPS).toBe(SLIPPAGE_DEFAULT_BPS);
    expect(BUY_DEADLINE_SECONDS).toBe(SEND_DEADLINE_SECONDS);
    expect(BUY_MAX_VALID_SECONDS).toBe(QUOTE_TTL_SECONDS);
  });
});

describe("parsePreparedBuy", () => {
  it("accepts the server's own prepared buy for this request", async () => {
    const value = await prepared();
    const b = parsePreparedBuy(value, identity);
    expect(b).not.toBeNull();
    expect(b!.transaction.value).toBe(BigInt(AMOUNT));
    expect(b!.deadline).toBe(b!.blockTimestamp + 60);
    expect(b!.chainId).toBe(FORK);
  });

  it("refuses Base's chain id even if both sides say it", async () => {
    const value = { ...(await prepared()), chainId: 8453 };
    expect(parsePreparedBuy(value, { ...identity, chainId: 8453 })).toBeNull();
  });

  it.each([
    ["another token", { token: `0x${"11".repeat(20)}` }],
    ["another amount", { amountIn: "20000000000000000" }],
    ["another slippage", { slippageBps: 50 }],
    ["another sender", { sender: `0x${"22".repeat(20)}` }],
    ["another fork", { chainId: 1337 }],
    ["slippage over 3%", { slippageBps: 301 }],
  ])("refuses an answer for %s", async (_, over) => {
    expect(parsePreparedBuy(await prepared(), { ...identity, ...over })).toBeNull();
  });

  it.each([
    [
      "a simulated (preview) status",
      (v: Record<string, unknown>) => ({ ...v, status: "simulated" }),
    ],
    ["no fork network", (v: Record<string, unknown>) => ({ ...v, network: "base" })],
    [
      "a longer validity",
      (v: Record<string, unknown>) => ({
        ...v,
        expiresAt: (v.quotedAt as number) + 16,
        validForSeconds: 16,
      }),
    ],
    [
      "another deadline",
      (v: Record<string, unknown>) => ({ ...v, deadline: (v.deadline as number) + 1 }),
    ],
    ["another minimum label", (v: Record<string, unknown>) => ({ ...v, minReceived: "1" })],
    [
      "another target",
      (v: Record<string, unknown>) => ({
        ...v,
        transaction: { ...(v.transaction as object), to: `0x${"33".repeat(20)}` },
      }),
    ],
    [
      "another value",
      (v: Record<string, unknown>) => ({
        ...v,
        transaction: { ...(v.transaction as object), value: "1" },
      }),
    ],
    ["an unknown warning", (v: Record<string, unknown>) => ({ ...v, warnings: ["anything"] })],
  ])("refuses %s", async (_, change) => {
    expect(parsePreparedBuy(change(await prepared()), identity)).toBeNull();
  });

  it.each([2, 18, 19, 23, 24, 25, 30, 31, 33, 34])(
    "refuses calldata whose word %i disagrees with its labels",
    async (w) => {
      const v = await prepared();
      const tx = v.transaction as { data: string };
      expect(
        parsePreparedBuy({ ...v, transaction: { ...tx, data: flip(tx.data, w) } }, identity),
      ).toBeNull();
    },
  );

  it("refuses calldata of another length or selector", async () => {
    const v = await prepared();
    const tx = v.transaction as { data: string };
    for (const data of [`${tx.data}00`, `0x12345678${tx.data.slice(10)}`, tx.data.toUpperCase()]) {
      expect(parsePreparedBuy({ ...v, transaction: { ...tx, data } }, identity)).toBeNull();
    }
  });
});

describe("parseTxStatus", () => {
  const expected = { hash: `0x${"ab".repeat(32)}`, account: `0x${"22".repeat(20)}`, token: TOKEN };
  const ok = {
    status: "observed",
    ...expected,
    state: "confirmed",
    blockNumber: 100,
    confirmations: 5,
    requiredConfirmations: 5,
    received: "500",
  };
  it("accepts an answer for this hash, account and token", () => {
    expect(parseTxStatus(ok, expected)).toEqual(ok);
  });
  it.each([
    ["another hash", { hash: `0x${"cd".repeat(32)}` }],
    ["another account", { account: TOKEN }],
    ["an unknown state", { state: "dropped" }],
    ["confirmed with nothing received", { received: "0" }],
    ["a fractional count", { confirmations: 1.5 }],
  ])("refuses %s", (_, over) => {
    expect(parseTxStatus({ ...ok, ...over }, expected)).toBeNull();
  });
});

describe("parsePreparedBuy on Base mainnet (owner decision 2026-12-16)", () => {
  const base = async (): Promise<Record<string, unknown>> => ({
    ...(await prepared()),
    chainId: 8453,
    network: "base",
  });

  it("accepts a buy labelled Base mainnet only when the page expects Base", async () => {
    const b = parsePreparedBuy(await base(), { ...identity, chainId: 8453 });
    expect(b).not.toBeNull();
    expect(b!.chainId).toBe(8453);
    expect(b!.transaction.value).toBe(BigInt(AMOUNT));
  });

  it.each([
    ["the Base label on a fork chain id", { chainId: FORK, network: "base" }, FORK],
    ["the Base label when the page expects the fork", { chainId: 8453, network: "base" }, FORK],
    ["the fork label on Base", { chainId: 8453, network: "fork" }, 8453],
    ["no label on Base", { chainId: 8453, network: undefined }, 8453],
    ["another label on Base", { chainId: 8453, network: "mainnet" }, 8453],
  ])("refuses %s", async (_, over, expected) => {
    const value = { ...(await prepared()), ...over };
    expect(parsePreparedBuy(value, { ...identity, chainId: expected })).toBeNull();
  });

  it("keeps every other check on Base: slippage over 3% and a changed calldata word are refused", async () => {
    expect(
      parsePreparedBuy(await base(), { ...identity, chainId: 8453, slippageBps: 301 }),
    ).toBeNull();
    const v = await base();
    const tx = v.transaction as { data: string };
    expect(
      parsePreparedBuy(
        { ...v, transaction: { ...tx, data: flip(tx.data, 2) } },
        { ...identity, chainId: 8453 },
      ),
    ).toBeNull();
  });
});
