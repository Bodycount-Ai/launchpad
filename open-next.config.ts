// OpenNext settings for running Bodycount AI on Cloudflare Workers (free plan).
// Read-only cache: pages prerendered at build time are served from Workers static assets.
// No R2, KV or D1, so nothing here touches the account's other free allowances.
import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});
