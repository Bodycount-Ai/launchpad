import "server-only";

import { FIXTURE_ENV_VAR } from "@/server/providers/fixture-mode";
import { FORK_CHAIN_ID_VAR, FORK_URL_VAR } from "./fork";

/**
 * Base mainnet trading (owner decision 2026-12-16: real-money buys and sells on Base without an
 * independent security review, risk accepted by the owner). OFF unless the server's environment
 * sets exactly `BODYCOUNT_MAINNET_TRADING=enabled`. Nothing in the repository sets it: turning it
 * on is a deployment step the owner takes on purpose.
 *
 * When it is on, the server prepares the same verified buys and sells as fork mode (fresh `purpose:
 * "send"` simulation, D2 slippage and deadline, exact and expiring approvals), but on Base itself
 * (chain id 8453) and read through the normal RPC settings, so at least two independent endpoints
 * must agree on every answer (fork mode is the only place one endpoint is enough).
 *
 * It refuses to combine with fork mode or with recorded fixtures: a server is either a local fork
 * test, a fixture test, or a mainnet server. Any other value of the variable is a misconfiguration
 * and stops the server from starting (src/server/startup.ts), so a typo never half-enables it.
 */
export const MAINNET_TRADING_VAR = "BODYCOUNT_MAINNET_TRADING";
/** The one value that turns mainnet trading on. */
export const MAINNET_TRADING_ON = "enabled";

export type MainnetTradingConfig = { mode: "off" } | { mode: "on" } | { mode: "invalid" };

/** Pure, so it can be tested without touching `process.env`. */
export function parseMainnetTrading(env: Record<string, string | undefined>): MainnetTradingConfig {
  const raw = env[MAINNET_TRADING_VAR];
  if (raw === undefined || raw.trim() === "") return { mode: "off" };
  return raw === MAINNET_TRADING_ON ? { mode: "on" } : { mode: "invalid" };
}

export class MainnetTradingConfigError extends Error {
  constructor(problem: "invalid" | "fork" | "fixtures") {
    super(
      problem === "fork"
        ? `${MAINNET_TRADING_VAR} cannot be combined with fork mode (${FORK_URL_VAR} / ` +
            `${FORK_CHAIN_ID_VAR}). Unset one of them.`
        : problem === "fixtures"
          ? `${MAINNET_TRADING_VAR} cannot be combined with recorded fixture data. Unset one of them.`
          : `${MAINNET_TRADING_VAR} must be unset (trading off) or exactly "${MAINNET_TRADING_ON}".`,
    );
    this.name = "MainnetTradingConfigError";
  }
}

const isSet = (v: string | undefined) => v !== undefined && v.trim() !== "";

/** Throws unless mainnet trading is off, or validly on without fork mode and without fixtures. */
export function assertMainnetTradingAllowed(
  env: Record<string, string | undefined> = process.env,
): void {
  const config = parseMainnetTrading(env);
  if (config.mode === "off") return;
  if (config.mode === "invalid") throw new MainnetTradingConfigError("invalid");
  if (isSet(env[FORK_URL_VAR]) || isSet(env[FORK_CHAIN_ID_VAR])) {
    throw new MainnetTradingConfigError("fork");
  }
  if (env[FIXTURE_ENV_VAR] === "1") throw new MainnetTradingConfigError("fixtures");
}

/**
 * Whether this server prepares Base mainnet trades. Fails closed: a configuration that is not
 * allowed (see above) answers false instead of throwing, so no route can prepare a mainnet trade
 * on it even if the startup check were skipped.
 */
export function mainnetTradingEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  try {
    assertMainnetTradingAllowed(env);
  } catch {
    return false;
  }
  return parseMainnetTrading(env).mode === "on";
}
