import { defineConfig } from "@playwright/test";

/**
 * The launch-and-claim test on a LOCAL fork of Base (e2e-fork/). It needs anvil on
 * 127.0.0.1:8545 (chain id 31337) and the app in fork mode (`next dev`) on 127.0.0.1:3000, both
 * started by .github/workflows/fork-launch.yml. It never runs in the normal test suite.
 */
export default defineConfig({
  testDir: "./e2e-fork",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
