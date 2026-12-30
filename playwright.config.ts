import { defineConfig } from "@playwright/test";

const PORT = 3200;

/**
 * End-to-end security smoke tests against a real production server (`next start`).
 * They exist because several important properties (a CSP header on every page, a nonce on
 * every script, hydration) cannot be verified by unit tests. Run `npm run test:e2e`.
 *
 * Locally, if Playwright cannot find its browser, point PW_CHROMIUM_PATH at a Chromium binary.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    launchOptions: process.env.PW_CHROMIUM_PATH
      ? { executablePath: process.env.PW_CHROMIUM_PATH }
      : {},
  },
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      // Requests without this header share one bucket; the page-limit test sends its own, so its
      // count is deterministic. See docs/SECURITY.md.
      TRUSTED_PROXY_HEADER: "x-real-ip",
      NEXT_TELEMETRY_DISABLED: "1",
      // Answer from the recorded Clanker responses so CI never depends on the live API. The server
      // shows a "Test mode" banner while this is on. Live smoke tests are separate and opt-in
      // (CLANKER_LIVE=1, see src/server/providers/clanker/live.test.ts).
      BODYCOUNT_E2E_FIXTURES: "1",
      // The suite runs `next start` (NODE_ENV=production), which refuses the switch above unless
      // told this is the test harness. See src/server/providers/fixture-mode.ts.
      BODYCOUNT_E2E_ALLOW_PRODUCTION_BUILD: "1",
    },
  },
});
