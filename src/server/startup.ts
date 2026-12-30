import "server-only";

import { assertFixtureModeAllowed } from "@/server/providers/fixture-mode";
import { assertForkModeAllowed } from "@/server/trade/fork";
import { assertMainnetTradingAllowed } from "@/server/trade/mainnet";

/**
 * `process.exit` where it exists (the Node.js server). Read off `globalThis` because Next also
 * compiles the instrumentation file for the Edge runtime, where a literal `process.exit` is a
 * build warning; there it is simply absent and the thrown error is all we have.
 */
function nodeExit(code: number): void {
  (globalThis as { process?: { exit?: (code: number) => void } }).process?.exit?.(code);
}

/**
 * Configuration that must stop a production server from starting. Called once from
 * src/instrumentation.ts, before any request is served.
 *
 * Throwing from the instrumentation hook is not enough on its own: Next.js logs it and keeps the
 * server up answering 500 to everything. A misconfigured deployment should fail its start (and
 * its health check) loudly, so the process exits with a non-zero status. `exit` is injectable for
 * tests.
 */
export function enforceStartupConfig(exit: (code: number) => void = nodeExit): void {
  try {
    assertFixtureModeAllowed();
    // Fork mode prepares wallet transactions for a LOCAL fork; a production server never starts with it.
    assertForkModeAllowed();
    // Mainnet trading is off unless set exactly; a bad value, or one combined with fork mode or
    // fixtures, stops the server instead of half-enabling it (src/server/trade/mainnet.ts).
    assertMainnetTradingAllowed();
  } catch (error) {
    console.error(`Refusing to start: ${error instanceof Error ? error.message : "bad config"}`);
    exit(1);
    throw error; // reached only if `exit` returned (tests, or a runtime that ignores exit)
  }
}
