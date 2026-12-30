import "server-only";
import { SOLANA_FEE_LEVELS_BPS } from "./curve";
import { solanaEnv } from "./env";

/** What the pages need to know about the Solana side, with nothing secret in it. */
export type SolanaPageState =
  "off" | "misconfigured" | "needs_setup" | "ready" | "ready_no_storage";

/** The trading fees a Solana launcher can pick right now, in percent (all of them before setup). */
export function solanaFeeLevelsPercent(): number[] {
  const env = solanaEnv();
  const bps = env.state === "ready" ? env.templates.map((t) => t.feeBps) : SOLANA_FEE_LEVELS_BPS;
  return bps.map((b) => b / 100);
}

/** Whether the owner's setup page has something to make (the first setup, or missing fee levels). */
export function solanaSetupOpen(): boolean {
  const env = solanaEnv();
  return env.state === "needs_setup" || (env.state === "ready" && env.missingFeeBps.length > 0);
}

export function solanaPageState(): SolanaPageState {
  const env = solanaEnv();
  if (env.state === "ready") return env.canStore ? "ready" : "ready_no_storage";
  return env.state;
}
