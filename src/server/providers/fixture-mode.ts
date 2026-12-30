import "server-only";

/**
 * The environment variable that makes the server answer from recorded fixtures instead of the
 * live Clanker API. It exists ONLY so end-to-end tests are deterministic (see playwright.config.ts).
 * It is off unless set to exactly "1", it is never set by any deploy config, and while it is on
 * every page shows a banner saying the data is recorded test data.
 */
export const FIXTURE_ENV_VAR = "BODYCOUNT_E2E_FIXTURES";

/**
 * A production server (NODE_ENV=production, which `next start` sets) refuses to run with the
 * fixture switch on, so a stray variable can never make a live deployment quietly serve recorded
 * data. The end-to-end suite runs against a production build (`next start`), so it must say so
 * with this second, equally test-only variable (set in playwright.config.ts and nowhere else).
 * Setting both on a real deployment is a deliberate act; the page banner and the
 * `X-Fixture-Data` header still show it.
 */
export const FIXTURE_PRODUCTION_ACK_VAR = "BODYCOUNT_E2E_ALLOW_PRODUCTION_BUILD";

export class FixtureModeConfigError extends Error {
  constructor() {
    super(
      `${FIXTURE_ENV_VAR}=1 is set on a production server. It serves recorded test data instead of ` +
        "live data and is for the end-to-end tests only. Unset it.",
    );
    this.name = "FixtureModeConfigError";
  }
}

/** Throws if the fixture switch is on in production without the end-to-end acknowledgement. */
export function assertFixtureModeAllowed(
  env: Record<string, string | undefined> = process.env,
): void {
  if (
    env[FIXTURE_ENV_VAR] === "1" &&
    env.NODE_ENV === "production" &&
    env[FIXTURE_PRODUCTION_ACK_VAR] !== "1"
  ) {
    throw new FixtureModeConfigError();
  }
}

/**
 * Whether recorded fixtures are in use. Fails closed: on a misconfigured production server it
 * throws instead of answering, so no page or API route can serve recorded data there even if the
 * startup check (src/instrumentation.ts) were skipped.
 */
export function isFixtureMode(): boolean {
  assertFixtureModeAllowed();
  return process.env[FIXTURE_ENV_VAR] === "1";
}
