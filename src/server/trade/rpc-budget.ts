import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";
import { REGISTRY_ENTRIES } from "./registry";

/**
 * RPC reliability controls for the trade layer: per-endpoint request budgets and per-endpoint
 * backoff. This module makes no requests. `chain-rpc.ts` asks it before every request (`admit`)
 * and tells it how each one went (`report`); `index.ts` reserves a job's whole budget before the
 * job starts (`reserve`) and runs the job inside that reservation (`run`).
 *
 * None of the limits here are known provider limits. Public RPC providers do not publish limits we
 * have verified, and a provider can change them at any time. The defaults (config.ts) are
 * self-imposed ceilings for one server process; see docs/SECURITY.md, "RPC budgets and backoff".
 *
 * Everything here only ever REFUSES work. A refused request throws `ChainReadError("unavailable")`
 * in chain-rpc.ts, which every engine already turns into `unverifiable`, so a budget or a backoff
 * can never produce a trade answer, only withhold one.
 */

export interface RpcLimits {
  /** Sustained requests per minute allowed to EACH endpoint (a token bucket's refill rate). */
  requestsPerMinute: number;
  /** The most requests to one endpoint that may be reserved at once (the bucket's capacity). */
  burst: number;
  /**
   * First cooldown after a failure (see `RpcReport`), in ms. It doubles for each new cooldown
   * window that starts without a success since the last one; failures and successes inside a
   * running window do not count. At least 1 s (config.ts).
   */
  backoffBaseMs: number;
  /** The longest backoff, in ms (also the cap on a server's Retry-After). At least 10 s. */
  backoffMaxMs: number;
  /** How many trade-support lookups may run at once (cache hits do not count). */
  supportMaxInFlight: number;
}

/** Requests each snapshot makes per endpoint: eth_chainId, the head, and the pinned block. */
const SNAPSHOT_REQUESTS = 3;
/** The re-read of the pinned block after a job's last read (`confirmCanonical`), per endpoint. */
const CANONICAL_CHECK = 1;
const READ_ENTRIES = REGISTRY_ENTRIES.filter((c) => c.use === "read").length;
/** Headroom over the structural maximum, so a small change in a read path cannot strand a job. */
const COST_MARGIN = 2;

/**
 * The most requests ONE job can make to EACH endpoint, worked out from the code paths (and checked
 * against the in-memory reader in rpc-budget.test.ts), plus a small margin. A job is refused
 * before it starts unless this many units are free on every endpoint; what it does not use is
 * refunded when it ends. A job that tries to go past its reservation is stopped (fail closed).
 *
 * - resolve: snapshot + the hourly code check of every pinned entry + two batched eth_calls + the
 *   canonical-block re-read, plus a third batch (one StateView read) for a pool no one has traded
 *   yet. With the hourly check cached the real cost is 6 (7 for an untraded pool); the reservation
 *   still covers a cold check.
 * - quote: snapshot + the per-quote code check (`use: "read"` entries) + two or three batches (as for resolve) + the Quoter's
 *   `poolManager` read + the quote + the canonical-block re-read.
 * - simulate: the quote's reads + the final and the control simulation + the canonical-block
 *   re-read (once, after the simulations).
 * - sellPreview: the quote's reads (the sell rates ride in the same batch) + the control
 *   simulation + Permit2's code + one batch of the sender's balance and allowances + the final
 *   simulation (run only when the sender is ready, reserved always) + the canonical-block re-read
 *   (once, after the last read).
 */
export const JOB_COST = {
  resolve: SNAPSHOT_REQUESTS + REGISTRY_ENTRIES.length + 3 + CANONICAL_CHECK + COST_MARGIN,
  quote: SNAPSHOT_REQUESTS + READ_ENTRIES + 3 + 2 + CANONICAL_CHECK + COST_MARGIN,
  simulate: SNAPSHOT_REQUESTS + READ_ENTRIES + 3 + 2 + 2 + CANONICAL_CHECK + COST_MARGIN,
  sellPreview: SNAPSHOT_REQUESTS + READ_ENTRIES + 3 + 2 + 1 + 1 + 2 + CANONICAL_CHECK + COST_MARGIN,
  /**
   * Following one sent transaction (chain-rpc.ts `createTxReader`, fork mode only in PR A): chain
   * id, head, transaction, receipt, block at the receipt's height.
   */
  status: 5 + COST_MARGIN,
  /**
   * A sent SELL (Phase 4.5b PR C): the five reads above, then the chain id again and the account's
   * balance and transaction count at the receipt's block and the block before (chain-rpc.ts
   * `balanceChange`).
   */
  sellStatus: 5 + 5 + COST_MARGIN,
  /**
   * Bodycount launch and creator-fee reads (launch-reads.ts): the snapshot, the code of the factory
   * and the fee escrow, one eth_call, and the canonical check.
   */
  launchRead: SNAPSHOT_REQUESTS + 2 + 1 + CANONICAL_CHECK + COST_MARGIN,
  /** A token's name and symbol for display (launch-reads.ts `readTokenNames`): two eth_calls. */
  tokenNames: SNAPSHOT_REQUESTS + 2 + 2 + CANONICAL_CHECK + COST_MARGIN,
  /** Following a sent launch or fee claim: the same five reads as `status`. */
  launchStatus: 5 + COST_MARGIN,
} as const;
export type RpcJob = keyof typeof JOB_COST;

export const MAX_JOB_COST = Math.max(...Object.values(JOB_COST));

/** How one request went, as far as availability is concerned. */
export type RpcReport =
  /**
   * A genuine success: a well-formed JSON-RPC reply with a `result` and no `error`. A revert or any
   * other JSON-RPC error is not reported at all (chain-rpc.ts), so it neither resets nor counts.
   */
  | { kind: "ok" }
  /** HTTP 429, or JSON-RPC error -32005 "limit exceeded" (EIP-1474). */
  | { kind: "throttled"; retryAfter: string | null }
  /**
   * HTTP 5xx on any method; and, for the two block-reading methods only (`eth_chainId`,
   * `eth_getBlockByNumber`, which carry no user input), a timeout, a network failure or any other
   * non-2xx reply.
   */
  | { kind: "server_error"; retryAfter: string | null };

/** What chain-rpc.ts needs: may this request go out, and how did it go. */
export interface RpcGate {
  admit(url: string): boolean;
  report(url: string, outcome: RpcReport): void;
}

/** A job's reservation. `take` spends one unit on one endpoint; `release` refunds the rest. */
export interface RpcLease {
  take(url: string): boolean;
  release(): void;
}

/**
 * Retry-After as delay-seconds or an HTTP-date (RFC 9110 §10.2.3), in ms from `now`. Anything else
 * (absent, negative, junk) is null and the plain exponential backoff applies.
 */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (value === null) return null;
  const text = value.trim();
  if (/^\d{1,9}$/.test(text)) return Number(text) * 1000;
  if (!/[a-z]/i.test(text)) return null;
  const at = Date.parse(text);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, at - now);
}

interface Endpoint {
  tokens: number;
  refilledAt: number;
  failures: number;
  coolUntil: number;
}

export interface RpcController extends RpcGate {
  /** True when any endpoint is backing off: every job needs every endpoint, so none can run. */
  coolingDown(): boolean;
  /** Reserve `cost` requests on EVERY endpoint at once, or nothing (null) if any lacks them. */
  reserve(cost: number): RpcLease | null;
  /** Runs `fn` with `lease` as the budget every request it makes is charged to. */
  run<T>(lease: RpcLease, fn: () => Promise<T>): Promise<T>;
}

/**
 * Monotonic milliseconds for every interval here (refill and cooldowns). The wall clock can be
 * stepped backwards (NTP, a resumed VM), which would stretch a running cooldown by the size of the
 * step; `performance.now()` cannot go backwards.
 */
const monotonicNow = () => performance.now();

export function createRpcController(
  urls: readonly string[],
  limits: RpcLimits,
  options: {
    /** Monotonic clock for intervals (tests inject one). */
    now?: () => number;
    /** Wall clock, used only to read a Retry-After HTTP-date (tests inject one). */
    wallNow?: () => number;
    requireLease?: boolean;
  } = {},
): RpcController {
  const now = options.now ?? monotonicNow;
  const wallNow = options.wallNow ?? Date.now;
  const requireLease = options.requireLease ?? true;
  const perMs = limits.requestsPerMinute / 60_000;
  const endpoints = new Map<string, Endpoint>();
  for (const url of urls) {
    endpoints.set(url, { tokens: limits.burst, refilledAt: now(), failures: 0, coolUntil: 0 });
  }
  const storage = new AsyncLocalStorage<RpcLease>();

  function refill(e: Endpoint, t: number) {
    if (t > e.refilledAt) {
      e.tokens = Math.min(limits.burst, e.tokens + (t - e.refilledAt) * perMs);
      e.refilledAt = t;
    }
  }

  function coolingDown(): boolean {
    const t = now();
    for (const e of endpoints.values()) if (e.coolUntil > t) return true;
    return false;
  }

  function reserve(cost: number): RpcLease | null {
    if (!Number.isInteger(cost) || cost < 1 || cost > limits.burst) return null;
    const t = now();
    const all = [...endpoints.values()];
    if (all.length === 0) return null;
    for (const e of all) refill(e, t);
    if (all.some((e) => e.tokens < cost)) return null;
    for (const e of all) e.tokens -= cost;

    const used = new Map<string, number>();
    let open = true;
    return {
      take(url) {
        if (!open || !endpoints.has(url)) return false;
        const n = used.get(url) ?? 0;
        if (n >= cost) return false;
        used.set(url, n + 1);
        return true;
      },
      release() {
        if (!open) return;
        open = false;
        const r = now();
        for (const [url, e] of endpoints) {
          refill(e, r);
          e.tokens = Math.min(limits.burst, e.tokens + (cost - (used.get(url) ?? 0)));
        }
      },
    };
  }

  function admit(url: string): boolean {
    const e = endpoints.get(url);
    if (!e || e.coolUntil > now()) return false;
    const lease = storage.getStore();
    if (!lease) return !requireLease;
    return lease.take(url);
  }

  function report(url: string, outcome: RpcReport) {
    const e = endpoints.get(url);
    if (!e) return;
    const t = now();
    if (outcome.kind === "ok") {
      // A success that lands while a window is running is ignored: it is a reply to a request sent
      // before the window opened (admit refuses new ones during it), so it says nothing about the
      // endpoint now. Without this, the stale successes of partial throttling (one 429 among
      // parallel successes) would reset the count at once. It does not make partial throttling
      // escalate in real jobs: each job's fresh eth_chainId and block reads succeed after the
      // window and reset the count (see docs/SECURITY.md, "Successes inside a window are ignored").
      if (e.coolUntil > t) return;
      e.failures = 0;
      return;
    }
    const hinted = parseRetryAfter(outcome.retryAfter, wallNow());
    const clampedHint =
      hinted === null
        ? null
        : Math.min(limits.backoffMaxMs, Math.max(limits.backoffBaseMs, hinted));
    if (e.coolUntil > t) {
      // This endpoint is already cooling down: the failure belongs to the window that is running
      // (typically a request that was in flight when the window opened, such as the other nine of
      // ten parallel reads that all got 429). It is not a new failure in a row, so it neither
      // counts nor doubles anything. A server's Retry-After may still lengthen the window, within
      // [base, max]; nothing here ever shortens it.
      if (clampedHint !== null) e.coolUntil = Math.max(e.coolUntil, t + clampedHint);
      return;
    }
    // A new window: one more failure in a row since the last success.
    e.failures += 1;
    const exponential = Math.min(
      limits.backoffMaxMs,
      limits.backoffBaseMs * 2 ** Math.min(e.failures - 1, 30),
    );
    const delay = clampedHint === null ? exponential : Math.max(exponential, clampedHint);
    e.coolUntil = Math.max(e.coolUntil, t + delay);
  }

  return {
    admit,
    report,
    coolingDown,
    reserve,
    run: (lease, fn) => storage.run(lease, fn),
  };
}
