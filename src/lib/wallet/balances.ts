import { isEvmAddress } from "@/lib/validation";
import type { ReadSession } from "./controller";

/** Most tokens one read will check, and how many wallet requests may be in flight at once. */
export const MAX_TOKENS = 25;
export const CONCURRENCY = 4;

/**
 * What we learned about one token. `unreadable` is its own state and is NEVER shown as zero: it
 * means the wallet's connection did not give a usable answer (no such contract, a malformed or
 * missing answer, an error or a timeout, or unusable decimals).
 */
export type TokenReading =
  | { address: string; status: "none" }
  | { address: string; status: "held"; raw: bigint; decimals: number }
  | { address: string; status: "unreadable" };

export interface BalanceData {
  account: `0x${string}`;
  /** Wei, or null when it could not be read (never shown as zero). */
  ethWei: bigint | null;
  /** In the order given. */
  tokens: TokenReading[];
  /** When the answers arrived (ms), by the browser's clock. */
  fetchedAt: number;
}

export type BalanceOutcome =
  /** Every answer belongs to the account and chain the read started on. */
  | { kind: "ok"; data: BalanceData }
  /** The account, network or connection changed during the read: nothing is reported. */
  | { kind: "stale" }
  /** The network could not be re-confirmed after the reads, so none of them is trusted. */
  | { kind: "unverified" };

/** Run `items` through `work` with at most `limit` in flight, stopping early once `stop()`. */
async function pool<T>(
  items: T[],
  limit: number,
  stop: () => boolean,
  work: (item: T) => Promise<void>,
) {
  let next = 0;
  const lane = async () => {
    while (next < items.length && !stop()) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/**
 * Read the ETH balance (optionally) and the balance of each token for the session's account.
 * Tokens are checked with `balanceOf`; only a non-zero balance is followed by a `decimals()` read.
 * Nothing is reported unless, after every read, the session is still current AND the wallet
 * confirms it is still on Base, so answers cannot mix accounts or chains. Never throws.
 */
export async function loadBalances(
  session: ReadSession,
  tokenAddresses: readonly string[],
  options: { includeEth: boolean },
  now: () => number = Date.now,
): Promise<BalanceOutcome> {
  const addresses = [
    ...new Set(tokenAddresses.filter(isEvmAddress).map((a) => a.toLowerCase())),
  ].slice(0, MAX_TOKENS);
  const stale = () => !session.isCurrent();

  let ethWei: bigint | null = null;
  const raw = new Map<string, bigint | "error">();
  const decimals = new Map<string, number | "error">();

  const tasks: (() => Promise<void>)[] = [];
  if (options.includeEth) {
    tasks.push(async () => {
      try {
        ethWei = await session.ethBalance();
      } catch {
        ethWei = null;
      }
    });
  }
  for (const address of addresses) {
    tasks.push(async () => {
      try {
        raw.set(address, await session.tokenBalance(address));
      } catch {
        raw.set(address, "error");
      }
    });
  }
  await pool(tasks, CONCURRENCY, stale, (task) => task());
  if (stale()) return { kind: "stale" };

  const held = addresses.filter((a) => {
    const v = raw.get(a);
    return typeof v === "bigint" && v > BigInt(0);
  });
  await pool(held, CONCURRENCY, stale, async (address) => {
    try {
      decimals.set(address, await session.tokenDecimals(address));
    } catch {
      decimals.set(address, "error");
    }
  });
  if (stale()) return { kind: "stale" };

  let onBase = false;
  try {
    onBase = await session.stillOnBase();
  } catch {
    if (stale()) return { kind: "stale" };
    return { kind: "unverified" };
  }
  if (stale() || !onBase) return { kind: "stale" };

  const tokens = addresses.map((address): TokenReading => {
    const balance = raw.get(address);
    if (typeof balance !== "bigint") return { address, status: "unreadable" };
    if (balance === BigInt(0)) return { address, status: "none" };
    const d = decimals.get(address);
    return typeof d === "number"
      ? { address, status: "held", raw: balance, decimals: d }
      : { address, status: "unreadable" };
  });
  return { kind: "ok", data: { account: session.account, ethWei, tokens, fetchedAt: now() } };
}
