import "server-only";

import { FIXTURE_ENV_VAR } from "@/server/providers/fixture-mode";
import { TRADE_CHAIN_ID } from "./registry";

/**
 * Fork mode (Phase 4.5b PR A): the ONLY configuration in which this app will prepare a buy for a
 * wallet to send. It points every trade read at ONE local fork of Base (for example Foundry's
 * `anvil --fork-url ... --chain-id 31337`) and is meant for local fork testing with the fork's own
 * test accounts. It is off unless both variables are set.
 *
 * Owner decisions (2026-12-16): wallet sending is approved for implementation and local fork testing
 * only, with no mainnet sends and no real funds, and the fork must use its own chain id, never
 * Base's 8453. So:
 *   - the fork's chain id must not be 8453. A transaction signed for the fork (EIP-155) is then not
 *     valid on Base, so a wallet that is accidentally on the real network cannot broadcast it there
 *     (the wallet also refuses a transaction whose chain id is not its active chain).
 *   - the URL must be plain http or https on a loopback address (127.0.0.1, localhost or [::1]):
 *     a fork on another machine is not "local".
 *   - a production server (`NODE_ENV=production`, which `next start` sets) refuses to START with
 *     either variable set, whatever else is set (src/server/startup.ts). There is no override.
 *   - it cannot be combined with the recorded-fixture switch.
 * With fork mode off, no buy can be prepared and the buy panel is not shown: the app is read-only
 * exactly as before.
 *
 * In fork mode there is only one endpoint, so "independent endpoints agree" (the normal rule) does
 * not apply; every answer is the fork's word. That is acceptable for a local test chain and is the
 * reason fork mode can never serve real users.
 */
export const FORK_URL_VAR = "BODYCOUNT_FORK_RPC_URL";
export const FORK_CHAIN_ID_VAR = "BODYCOUNT_FORK_CHAIN_ID";

export type ForkConfig =
  { mode: "off" } | { mode: "fork"; url: string; chainId: number } | { mode: "invalid" };

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** A positive decimal chain id, at most 2^32 - 1 (wallets reject larger ones in practice). */
const CHAIN_ID = /^[1-9][0-9]{0,9}$/;
const MAX_CHAIN_ID = 4_294_967_295;

const isSet = (v: string | undefined) => v !== undefined && v.trim() !== "";

/** Pure, so it can be tested without touching `process.env`. */
export function parseForkConfig(env: Record<string, string | undefined>): ForkConfig {
  const rawUrl = env[FORK_URL_VAR];
  const rawId = env[FORK_CHAIN_ID_VAR];
  if (!isSet(rawUrl) && !isSet(rawId)) return { mode: "off" };
  if (!isSet(rawUrl) || !isSet(rawId)) return { mode: "invalid" };

  let url: URL;
  try {
    url = new URL((rawUrl as string).trim());
  } catch {
    return { mode: "invalid" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { mode: "invalid" };
  if (url.username || url.password || url.hash || url.search) return { mode: "invalid" };
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return { mode: "invalid" };

  const idText = (rawId as string).trim();
  if (!CHAIN_ID.test(idText)) return { mode: "invalid" };
  const chainId = Number(idText);
  if (chainId > MAX_CHAIN_ID || chainId === TRADE_CHAIN_ID) return { mode: "invalid" };

  return { mode: "fork", url: url.toString(), chainId };
}

export class ForkModeConfigError extends Error {
  constructor(problem: "production" | "invalid" | "fixtures") {
    super(
      problem === "production"
        ? `${FORK_URL_VAR} / ${FORK_CHAIN_ID_VAR} are set on a production server. Fork mode is for ` +
            "local fork testing only and prepares wallet transactions. Unset them."
        : problem === "fixtures"
          ? "Fork mode cannot be combined with recorded fixture data. Unset one of them."
          : `Fork mode is misconfigured: ${FORK_URL_VAR} must be an http(s) URL on 127.0.0.1, ` +
            `localhost or [::1], and ${FORK_CHAIN_ID_VAR} a chain id other than ${TRADE_CHAIN_ID}.`,
    );
    this.name = "ForkModeConfigError";
  }
}

/** Throws unless fork mode is off, or validly on outside production and without fixtures. */
export function assertForkModeAllowed(env: Record<string, string | undefined> = process.env): void {
  const config = parseForkConfig(env);
  if (config.mode === "off") return;
  if (env.NODE_ENV === "production") throw new ForkModeConfigError("production");
  if (config.mode === "invalid") throw new ForkModeConfigError("invalid");
  if (env[FIXTURE_ENV_VAR] === "1") throw new ForkModeConfigError("fixtures");
}

/**
 * The fork settings. Fails closed: on a server where fork mode is not allowed it throws instead of
 * answering, so no route can prepare a buy there even if the startup check were skipped.
 */
export function readForkConfig(): ForkConfig {
  assertForkModeAllowed();
  return parseForkConfig(process.env);
}
