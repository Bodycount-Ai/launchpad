import { describe, expect, it } from "vitest";
import nextConfig, { API_HEADERS, SECURITY_HEADERS } from "../next.config";

const value = (list: { key: string; value: string }[], key: string) =>
  list.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;

describe("security headers config", () => {
  it("sets the baseline hardening headers", () => {
    expect(value(SECURITY_HEADERS, "X-Content-Type-Options")).toBe("nosniff");
    expect(value(SECURITY_HEADERS, "X-Frame-Options")).toBe("DENY");
    expect(value(SECURITY_HEADERS, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(value(SECURITY_HEADERS, "Strict-Transport-Security")).toMatch(/max-age=\d{7,}/);
    expect(value(SECURITY_HEADERS, "Permissions-Policy")).toContain("camera=()");
  });

  it("locks down API responses and prevents caching", () => {
    expect(value(API_HEADERS, "Content-Security-Policy")).toContain("default-src 'none'");
    expect(value(API_HEADERS, "Cache-Control")).toBe("no-store");
  });

  it("applies headers to all routes and hides the framework", async () => {
    const rules = await nextConfig.headers!();
    expect(rules.map((r) => r.source)).toEqual(["/:path*", "/api/:path*", "/api/sol/file/:path*"]);
    // Only the public Solana coin files may be loaded from other sites, and they stay sandboxed.
    const file = rules[2]!.headers;
    expect(file).toContainEqual({ key: "Cross-Origin-Resource-Policy", value: "cross-origin" });
    expect(file).toContainEqual({
      key: "Content-Security-Policy",
      value: "default-src 'none'; sandbox",
    });
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
