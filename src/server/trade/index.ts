import "server-only";

import type {
  TradePrepareBuy,
  TradePrepareSell,
  TradeQuote,
  TradeSellPreview,
  TradeSupport,
  TradeSwapSimulation,
  TradeTxKind,
  TradeTxStatus,
} from "@/lib/trade/types";
import { createCache } from "@/server/cache";
import { isFixtureMode } from "@/server/providers/fixture-mode";
import { createChainReader, createTxReader, type ChainRpcOptions } from "./chain-rpc";
import {
  readQuotePolicy,
  readRpcConfig,
  readRpcLimits,
  type RpcConfig,
  type RpcLimitsConfig,
} from "./config";
import { readForkConfig } from "./fork";
import { mainnetTradingEnabled } from "./mainnet";
import { TRADE_CHAIN_ID } from "./registry";
import { createQuoteEngine } from "./quote";
import { createSwapEngine, senderIsAllowed } from "./swap";
export { senderIsAllowed };
import { createTradeResolver } from "./resolve";
import { createRpcController, JOB_COST, type RpcController, type RpcJob } from "./rpc-budget";
import { reasonFor } from "./resolve";
import { txStateFor, withEthReceived } from "./tx-status";
import {
  readClaimableEth,
  readNativeLaunchFee,
  readTokenNames,
  type LaunchRead,
} from "./launch-reads";
import { launchStateFor, type LaunchTxStatus } from "./launch-status";
import { LAUNCH_RECEIPT_LIMITS } from "./tx-answer";

/** A verdict is reused for this long. Base blocks are about 0.2 s, so 30 s is still brief; fine for a read-only badge. */
const VERDICT_TTL_MS = 30_000;

type Verdict = Exclude<TradeSupport, { status: "unverifiable" }>;

const cache = createCache<Verdict, TradeSupport>({
  maxEntries: 500,
  ttlMs: VERDICT_TTL_MS,
  // Never serve an old verdict because the chain is unreachable now: stale "supported" is the one
  // answer this module must not give.
  staleOnErrorMs: 0,
  serveStaleOn: () => false,
});

// ---- shared RPC controls -------------------------------------------------------------------------

/**
 * The RPC settings, read ONCE per process together with the controller built from them, so the
 * endpoint list, the limits and the in-flight cap can never disagree with the budget in use (and a
 * later read cannot switch one trade read off while the others run on the earlier settings).
 */
interface RpcSettings {
  rpc: RpcConfig;
  limits: RpcLimitsConfig;
  /**
   * ONE budget-and-backoff controller for every reader in this process, so lookups, quotes and
   * simulations draw on the same per-endpoint budget and see the same backoff. Null when the RPC
   * settings or the limits are invalid: then no reader is built at all (fail closed).
   */
  controller: RpcController | null;
  /**
   * Where this server prepares trades for a wallet to send, or null (read-only: no buy or sell can
   * ever be prepared). Fork mode (fork.ts): every trade read goes to the ONE local fork endpoint, on
   * the fork's own chain id. Mainnet trading (mainnet.ts, off unless explicitly enabled): Base
   * itself, through the normal RPC settings, so independent endpoints must still agree.
   */
  trade: TradeMode | null;
  /** Extra reader options: the fork's chain id and single endpoint, or none. */
  readerOptions: Partial<ChainRpcOptions>;
}

/** Where trades are prepared: the local fork (fork.ts) or Base mainnet (mainnet.ts). */
export type TradeMode = { network: "fork"; chainId: number } | { network: "base"; chainId: 8453 };

let settings: RpcSettings | undefined;

function getSettings(): RpcSettings {
  if (settings === undefined) {
    let fork: ReturnType<typeof readForkConfig>;
    try {
      fork = readForkConfig();
    } catch {
      fork = { mode: "invalid" }; // refused (production, or misconfigured): no reads at all
    }
    const rpc: RpcConfig =
      fork.mode === "fork"
        ? { ok: true, urls: [fork.url] }
        : fork.mode === "invalid"
          ? { ok: false }
          : readRpcConfig();
    const limits = readRpcLimits();
    settings = {
      rpc,
      limits,
      controller: rpc.ok && limits.ok ? createRpcController(rpc.urls, limits.limits) : null,
      trade:
        fork.mode === "fork"
          ? { network: "fork", chainId: fork.chainId }
          : fork.mode === "off" && mainnetTradingEnabled()
            ? { network: "base", chainId: TRADE_CHAIN_ID }
            : null,
      readerOptions: fork.mode === "fork" ? { chainId: fork.chainId, minEndpoints: 1 } : {},
    };
  }
  return settings;
}

function getController(): RpcController | null {
  return getSettings().controller;
}

/** A reader whose every request is admitted by the shared controller (and needs a reservation). */
function budgetedReader(urls: readonly string[], gate: RpcController) {
  return createChainReader(urls, { ...getSettings().readerOptions, gate });
}

/**
 * Runs one chain job inside a reservation of its whole worst-case budget on every endpoint.
 * - An endpoint is backing off: `rpc_unavailable`, and nothing is sent.
 * - The budget cannot cover the job right now: `busy`, and nothing is sent.
 * - Otherwise the job runs; a request past its reservation is refused (the job fails closed as
 *   `rpc_unavailable`), and unused units are refunded when it ends, however it ends.
 * None of these outcomes is a trade answer, and none of them is cached.
 */
async function budgeted<T>(
  gate: RpcController,
  token: `0x${string}`,
  job: RpcJob,
  run: () => Promise<T>,
) {
  if (gate.coolingDown()) {
    return { status: "unverifiable" as const, token, reason: "rpc_unavailable" as const };
  }
  const lease = gate.reserve(JOB_COST[job]);
  if (!lease) return { status: "unverifiable" as const, token, reason: "busy" as const };
  try {
    return await gate.run(lease, run);
  } finally {
    lease.release();
  }
}

/** Why no engine could be built: the RPC settings, or the policy or limit settings, are invalid. */
function misconfigured(token: `0x${string}`) {
  return {
    status: "unverifiable" as const,
    token,
    reason: getSettings().rpc.ok
      ? ("policy_misconfigured" as const)
      : ("insufficient_endpoints" as const),
  };
}

// ---- trade support -------------------------------------------------------------------------------

let resolver: ReturnType<typeof createTradeResolver> | null | undefined;
let supportInFlight = 0;

function getResolver() {
  if (resolver === undefined) {
    const { rpc: config, controller: gate, readerOptions } = getSettings();
    // Two agreeing endpoints unless fork mode set its one local endpoint (readerOptions).
    resolver =
      config.ok && gate
        ? createTradeResolver({
            reader: budgetedReader(config.urls, gate),
            minEndpoints: readerOptions.minEndpoints,
          })
        : null;
  }
  return resolver;
}

/**
 * The verdict for one token address (already validated and lower-cased by the caller).
 * `supported` and `unsupported` are cached briefly; `unverifiable` never is, so a recovered
 * endpoint is used on the next request. Cache hits and callers that join a lookup already running
 * for the same address cost nothing; a new lookup needs one of `supportMaxInFlight` slots and a
 * budget reservation, or it is told `busy` (unverifiable, not cached).
 */
export async function getTradeSupport(token: `0x${string}`): Promise<TradeSupport> {
  if (isFixtureMode()) return { status: "unverifiable", token, reason: "fixture_mode" };
  const r = getResolver();
  const { controller: gate, limits } = getSettings();
  if (!r || !gate || !limits.ok) return misconfigured(token);
  const maxInFlight = limits.limits.supportMaxInFlight;
  const result = await cache.get(token, async () => {
    let verdict: TradeSupport;
    if (supportInFlight >= maxInFlight) {
      verdict = { status: "unverifiable", token, reason: "busy" };
    } else {
      supportInFlight += 1;
      try {
        verdict = await budgeted(gate, token, "resolve", () => r.resolve(token));
      } finally {
        supportInFlight -= 1;
      }
    }
    return verdict.status === "unverifiable"
      ? { ok: false, error: verdict }
      : { ok: true, value: verdict };
  });
  return result.ok ? result.value : result.error;
}

// ---- quotes (Phase 4.2) --------------------------------------------------------------------------

/** How many quotes may run at once on this server. Each one costs several RPC round trips. */
export const MAX_QUOTES_IN_FLIGHT = 4;
let quotesInFlight = 0;

let quoteEngine: ReturnType<typeof createQuoteEngine> | null | undefined;
let swapEngine: ReturnType<typeof createSwapEngine> | null | undefined;

function getQuoteEngine() {
  if (quoteEngine === undefined) {
    const { rpc, controller: gate, readerOptions } = getSettings();
    const policy = readQuotePolicy();
    quoteEngine =
      rpc.ok && policy.ok && gate
        ? createQuoteEngine({
            reader: budgetedReader(rpc.urls, gate),
            policy: policy.policy,
            minEndpoints: readerOptions.minEndpoints,
          })
        : null;
  }
  return quoteEngine;
}

function getSwapEngine() {
  if (swapEngine === undefined) {
    const { rpc, controller: gate, readerOptions } = getSettings();
    const policy = readQuotePolicy();
    swapEngine =
      rpc.ok && policy.ok && gate
        ? createSwapEngine({
            reader: budgetedReader(rpc.urls, gate),
            policy: policy.policy,
            minEndpoints: readerOptions.minEndpoints,
          })
        : null;
  }
  return swapEngine;
}

/** Runs one heavy chain job if a slot is free (shared by quotes and simulations). */
async function withSlot<T>(token: `0x${string}`, job: () => Promise<T>) {
  if (quotesInFlight >= MAX_QUOTES_IN_FLIGHT) {
    return { status: "unverifiable" as const, token, reason: "busy" as const };
  }
  quotesInFlight += 1;
  try {
    return await job();
  } finally {
    quotesInFlight -= 1;
  }
}

/**
 * A fresh quote for one token and amount (already validated by the caller). Never cached and never
 * served stale: a quote is a statement about one block. At most `MAX_QUOTES_IN_FLIGHT` run at
 * once; more are told to retry, because each costs several RPC calls to third-party endpoints.
 */
export async function getTradeQuote(
  token: `0x${string}`,
  amountIn: bigint,
  slippageBps: number,
): Promise<TradeQuote> {
  if (isFixtureMode()) return { status: "unverifiable", token, reason: "fixture_mode" };
  const engine = getQuoteEngine();
  const gate = getController();
  if (!engine || !gate) return misconfigured(token);
  return withSlot(token, () =>
    budgeted(gate, token, "quote", () => engine.quote({ token, amountIn, slippageBps })),
  );
}

/**
 * A verified, SIMULATED buy transaction (Phase 4.3). Never cached, never signed, never sent. Shares
 * the in-flight limit with quotes. The sender is an unauthenticated address claim that is only
 * ever simulated as.
 */
export async function getTradeSimulation(
  token: `0x${string}`,
  amountIn: bigint,
  slippageBps: number,
  sender: `0x${string}`,
): Promise<TradeSwapSimulation> {
  if (isFixtureMode()) return { status: "unverifiable", token, reason: "fixture_mode" };
  const engine = getSwapEngine();
  const gate = getController();
  if (!engine || !gate) return misconfigured(token);
  return withSlot(token, () =>
    budgeted(gate, token, "simulate", () =>
      engine.simulate({ token, amountIn, slippageBps, sender }),
    ),
  );
}

// ---- Phase 4.5b PR A: a buy for the wallet to send (fork mode, or Base mainnet when enabled) -------

/**
 * Whether this server prepares buys and sells for a wallet to send, and on which network: fork mode
 * (a local fork of Base with its own chain id, never in production; fork.ts), or Base mainnet when
 * mainnet trading is explicitly enabled (mainnet.ts). Otherwise the answer is null and the buy and
 * sell panels are not rendered.
 */
export function getBuyMode(): TradeMode | null {
  if (isFixtureMode()) return null;
  return getSettings().trade;
}

/**
 * Bodycount has no buying or selling (owner, 28 Dec 2026: "Take them out"); Smash and Ghost it open
 * the coin on Uniswap instead. So the server prepares and follows buys and sells only on a local
 * fork, where the fork launch test buys to earn test fees. With the Base mainnet switch on, Base
 * gets launches and creator fee claims only: no buy or sell is ever prepared for a wallet there.
 */
export function getSwapMode(): TradeMode | null {
  const mode = getBuyMode();
  return mode !== null && mode.network === "fork" ? mode : null;
}

/**
 * A fresh buy, built, verified and simulated with the D2 send rules, for the person's wallet to
 * send on the local fork, or on Base when mainnet trading is enabled. Never cached, never signed or
 * sent here. Null when buys are not enabled. Shares the in-flight limit and the budget with quotes and simulations.
 */
export async function prepareTradeBuy(
  token: `0x${string}`,
  amountIn: bigint,
  slippageBps: number,
  sender: `0x${string}`,
): Promise<TradePrepareBuy | null> {
  const mode = getSwapMode();
  if (!mode) return null;
  const engine = getSwapEngine();
  const gate = getController();
  if (!engine || !gate) return misconfigured(token);
  const sim = await withSlot(token, () =>
    budgeted(gate, token, "simulate", () =>
      engine.simulate({ token, amountIn, slippageBps, sender, purpose: "send" }),
    ),
  );
  if (sim.status !== "simulated") return sim;
  return { ...sim, status: "prepared", chainId: mode.chainId, network: mode.network };
}

let txReader: ReturnType<typeof createTxReader> | undefined;

/**
 * Where one sent buy stands (read-only, by hash). Null when buys are not enabled. Never cached:
 * every poll reads the chain again. Nothing is ever resent.
 */
export async function getTradeTxStatus(
  hash: `0x${string}`,
  account: `0x${string}`,
  token: `0x${string}`,
  kind: TradeTxKind = "buy",
): Promise<TradeTxStatus | null> {
  if (!getSwapMode()) return null;
  const { rpc, controller: gate, readerOptions } = getSettings();
  if (!rpc.ok || !gate) return misconfigured(token);
  if (txReader === undefined) txReader = createTxReader(rpc.urls, { ...readerOptions, gate });
  const reader = txReader;
  // A sell also measures the ETH the account received (four more reads per endpoint).
  return budgeted(gate, token, kind === "sell" ? "sellStatus" : "status", async () => {
    try {
      const observed = await reader.observe(hash);
      const state = txStateFor(kind, observed, hash, account, token);
      if (kind !== "sell" || state.status !== "observed" || state.state !== "confirmed") {
        return state;
      }
      // The sell's state stands even if the balance reads fail: then the ETH figure is unreadable.
      let change;
      try {
        change = await reader.balanceChange(observed, account);
      } catch {
        return {
          ...state,
          ethReceived: { status: "unavailable" as const, reason: "unreadable" as const },
        };
      }
      return withEthReceived(state, observed, change);
    } catch (error) {
      return { status: "unverifiable" as const, token, reason: reasonFor(error) };
    }
  });
}

/**
 * A read-only SELL preview (Phase 4.5b PR B): quote, verified calldata, a control simulation that
 * must reproduce the quote, the sender's public balance and allowances, and the full simulation
 * when the sender is ready. Never cached, never signed, never sent, and nothing is approved. Shares
 * the in-flight limit with quotes and simulations. `amountIn` is in token units.
 */
export async function getSellPreview(
  token: `0x${string}`,
  amountIn: bigint,
  slippageBps: number,
  sender: `0x${string}`,
): Promise<TradeSellPreview> {
  if (isFixtureMode()) return { status: "unverifiable", token, reason: "fixture_mode" };
  const engine = getSwapEngine();
  const gate = getController();
  if (!engine || !gate) return misconfigured(token);
  return withSlot(token, () =>
    budgeted(gate, token, "sellPreview", () =>
      engine.simulate({ side: "sell", token, amountIn, slippageBps, sender }),
    ),
  );
}

// ---- Phase 4.5b PR C: a sell for the wallet to send (fork mode, or Base mainnet when enabled) ------

/**
 * A fresh sell, built, verified and simulated with the D2 rules (slippage at most 3%, deadline 60 s
 * after the pinned block), for the person's wallet to send on the local fork, or on Base when
 * mainnet trading is enabled. When the sender is
 * not ready yet, no transaction is returned, only the exact approvals still missing. Never cached,
 * never signed or sent here. Null when trading is not enabled. Shares the in-flight limit and the budget with
 * quotes, simulations and sell previews (the same reads as a preview).
 */
export async function prepareTradeSell(
  token: `0x${string}`,
  amountIn: bigint,
  slippageBps: number,
  sender: `0x${string}`,
): Promise<TradePrepareSell | null> {
  const mode = getSwapMode();
  if (!mode) return null;
  const engine = getSwapEngine();
  const gate = getController();
  if (!engine || !gate) return misconfigured(token);
  const sell = await withSlot(token, () =>
    budgeted(gate, token, "sellPreview", () =>
      engine.simulate({ side: "sell", token, amountIn, slippageBps, sender, purpose: "send" }),
    ),
  );
  if (sell.status !== "sell_previewed") return sell;
  return { ...sell, status: "sell_prepared", chainId: mode.chainId, network: mode.network };
}

// ---- Bodycount: launch fee, claimable creator fees, and launch / claim status ---------------------

let launchReader: ReturnType<typeof createChainReader> | null | undefined;
let launchTxReader: ReturnType<typeof createTxReader> | undefined;

function getLaunchReader() {
  if (launchReader === undefined) {
    const { rpc, controller: gate } = getSettings();
    launchReader = rpc.ok && gate ? budgetedReader(rpc.urls, gate) : null;
  }
  return launchReader;
}

const NO_TOKEN = "0x0000000000000000000000000000000000000000" as const;

type LaunchReadAnswer = LaunchRead<bigint> | { status: "unverifiable"; reason: string };

/** The factory's ETH launch fee, read from Base (or the fork). Never cached. */
export async function getNativeLaunchFee(): Promise<LaunchReadAnswer> {
  if (isFixtureMode()) return { status: "unverifiable", reason: "fixture_mode" };
  const reader = getLaunchReader();
  const gate = getController();
  if (!reader || !gate) return { status: "unverifiable", reason: "insufficient_endpoints" };
  return budgeted(gate, NO_TOKEN, "launchRead", () => readNativeLaunchFee(reader));
}

/** ETH the Clanker v5 fee escrow holds for `recipient` right now. Never cached. */
export async function getClaimableEth(recipient: `0x${string}`): Promise<LaunchReadAnswer> {
  if (isFixtureMode()) return { status: "unverifiable", reason: "fixture_mode" };
  const reader = getLaunchReader();
  const gate = getController();
  if (!reader || !gate) return { status: "unverifiable", reason: "insufficient_endpoints" };
  return budgeted(gate, NO_TOKEN, "launchRead", () => readClaimableEth(reader, recipient));
}

const nameCache = new Map<string, { name: string | null; symbol: string | null }>();
const NAME_CACHE_MAX = 500;

/**
 * A token's own name and symbol (raw, untrusted, display only; see `readTokenNames`). A complete
 * read is kept in memory, since a Clanker token's name and symbol never change; a failed one is not.
 */
export async function getTokenNames(
  token: `0x${string}`,
): Promise<{ name: string | null; symbol: string | null } | null> {
  if (isFixtureMode()) return null;
  const hit = nameCache.get(token);
  if (hit) return hit;
  const reader = getLaunchReader();
  const gate = getController();
  if (!reader || !gate) return null;
  const answer = await budgeted(gate, token, "tokenNames", () => readTokenNames(reader, token));
  if (answer.status !== "read") return null;
  if (answer.value.name !== null && answer.value.symbol !== null) {
    if (nameCache.size >= NAME_CACHE_MAX) nameCache.clear();
    nameCache.set(token, answer.value);
  }
  return answer.value;
}

/**
 * Where one sent launch or fee claim stands, read from the chain by hash. Null when this server
 * does not prepare sends. A launch's token comes only from the pinned factory's `Launched` event.
 */
export async function getLaunchTxStatus(
  hash: `0x${string}`,
  account: `0x${string}`,
  kind: "launch" | "claim",
): Promise<LaunchTxStatus | null> {
  if (!getBuyMode()) return null;
  const { rpc, controller: gate, readerOptions } = getSettings();
  if (!rpc.ok || !gate) return { status: "unverifiable", reason: "insufficient_endpoints" };
  if (launchTxReader === undefined) {
    launchTxReader = createTxReader(rpc.urls, {
      ...readerOptions,
      gate,
      receiptLimits: LAUNCH_RECEIPT_LIMITS,
    });
  }
  const reader = launchTxReader;
  return budgeted(gate, NO_TOKEN, "launchStatus", async () => {
    try {
      return launchStateFor(kind, await reader.observe(hash), account);
    } catch (error) {
      return { status: "unverifiable" as const, reason: reasonFor(error) };
    }
  });
}
