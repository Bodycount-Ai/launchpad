import type { NextConfig } from "next";

/**
 * Headers applied to every response. The page Content-Security-Policy is NOT here:
 * it needs a per-request nonce, so it is set in `src/proxy.ts`.
 */
export const SECURITY_HEADERS = [
  // Tell browsers to use HTTPS for a year. Ignored over plain HTTP (e.g. localhost).
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // We need none of these browser features. Wallet features are not enabled yet.
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

/** API responses are JSON only: lock them down completely. */
export const API_HEADERS = [
  { key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" },
  { key: "Cache-Control", value: "no-store" },
];

/**
 * Cloudflare Workers (OpenNext) can't run Cache Components yet: renders hang there. The Cloudflare
 * build sets BODYCOUNT_CLOUDFLARE=1 and turns them off; every page then renders per request, which
 * the pages already do (they call `connection()`).
 */
const onCloudflare = process.env.BODYCOUNT_CLOUDFLARE === "1";

/** Public Solana coin files (logo, metadata): cacheable and loadable from any site. */
export const SOLANA_FILE_HEADERS = [
  { key: "Content-Security-Policy", value: "default-src 'none'; sandbox" },
  { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
  { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
  { key: "Access-Control-Allow-Origin", value: "*" },
];

const nextConfig: NextConfig = {
  cacheComponents: !onCloudflare,
  partialPrefetching: !onCloudflare,
  // Do not advertise the framework in an `X-Powered-By` header.
  poweredByHeader: false,
  // No image optimiser: the app renders no remote images yet, and the optimiser is an extra
  // server-side fetch surface (SSRF/DoS) we do not need. Revisit with an explicit allowlist.
  images: { unoptimized: true },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      { source: "/api/:path*", headers: API_HEADERS },
      // Solana coin files are read by wallets and explorers from their own sites: these win over
      // the API defaults above (the last matching header with the same key wins).
      { source: "/api/sol/file/:path*", headers: SOLANA_FILE_HEADERS },
    ];
  },
};

export default nextConfig;
