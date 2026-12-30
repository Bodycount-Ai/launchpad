import { describe, expect, it } from "vitest";
import { buildCsp } from "./csp";

describe("buildCsp", () => {
  const prod = buildCsp({ nonce: "abc12345678", isDev: false });
  const directive = (name: string) => prod.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

  it("only allows scripts from self or carrying the request nonce", () => {
    expect(directive("script-src")).toBe("script-src 'self' 'nonce-abc12345678' 'strict-dynamic'");
  });

  it("never allows unsafe-inline or unsafe-eval in production", () => {
    expect(prod).not.toContain("unsafe-inline");
    expect(prod).not.toContain("unsafe-eval");
  });

  it("blocks framing, plugins, base-tag hijack and cross-origin form posts", () => {
    expect(prod).toContain("frame-ancestors 'none'");
    expect(prod).toContain("object-src 'none'");
    expect(prod).toContain("base-uri 'self'");
    expect(prod).toContain("form-action 'self'");
  });

  it("allows third-party origins only in img-src, and only the exact token-logo hosts", () => {
    expect(directive("img-src")).toBe(
      "img-src 'self' data: blob: https://clankerworld.mypinata.cloud https://imagedelivery.net https://ipfs.io",
    );
    const others = prod.split("; ").filter((d) => !d.startsWith("img-src "));
    for (const d of others) expect(d).not.toMatch(/https?:/);
    expect(directive("img-src")).not.toMatch(/http:|\*| https: /);
    expect(prod).not.toContain("*");
  });

  it("only permits unsafe-eval in development", () => {
    expect(buildCsp({ nonce: "n1234567", isDev: true })).toContain("'unsafe-eval'");
  });

  it.each(["", "short", "x'; script-src *", "a b c d e f g h", "abc\n12345678", "a".repeat(200)])(
    "refuses a malformed nonce %j so it cannot inject directives",
    (nonce) => expect(() => buildCsp({ nonce, isDev: false })).toThrow("Invalid CSP nonce"),
  );
});
