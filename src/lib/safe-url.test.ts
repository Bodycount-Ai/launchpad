import { describe, expect, it } from "vitest";
import { describeExternalUrl, safeExternalUrl } from "./safe-url";

describe("safeExternalUrl: accepts ordinary links", () => {
  it("accepts and normalises https links", () => {
    expect(safeExternalUrl("https://example.com/path?x=1")).toBe("https://example.com/path?x=1");
    expect(safeExternalUrl("  https://Example.com  ")).toBe("https://example.com/");
    expect(safeExternalUrl("https://farcaster.xyz/satoushi/0x0774394a")).not.toBeNull();
    expect(safeExternalUrl("https://sub.domain.example.org/a#b")).not.toBeNull();
    expect(safeExternalUrl("https://example.com:443/x")).toBe("https://example.com/x");
    expect(safeExternalUrl("HTTPS://EXAMPLE.COM/")).toBe("https://example.com/");
    expect(safeExternalUrl("https:\\\\example.com\\path")).toBe("https://example.com/path");
  });

  it("percent-encodes markup in the query so it cannot be re-interpreted", () => {
    expect(safeExternalUrl("https://example.com/?q=<script>alert(1)</script>")).toBe(
      "https://example.com/?q=%3Cscript%3Ealert(1)%3C/script%3E",
    );
  });
});

describe("safeExternalUrl: rejects", () => {
  it.each([
    // script and non-web schemes
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "  javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "ftp://example.com",
    "http://example.com",
    "//example.com",
    // credentials and ports
    "https://user:pass@example.com",
    "https://user@example.com",
    "https://example.com:22/",
    "https://example.com:8443/x",
    // local and private names, including the trailing-dot forms that bypassed the first version
    "https://localhost/",
    "https://localhost./",
    "https://LOCALHOST./admin",
    "https://app.localhost/",
    "https://foo.localhost./",
    "https://printer.local/",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://router.lan/",
    "https://nas.home.arpa/",
    "https://1.0.0.127.in-addr.arpa/",
    "https://intranet.corp/",
    "https://wiki.intranet/",
    "https://thing.private/",
    "https://foo.test/",
    "https://foo.invalid/",
    "https://hidden.onion/",
    "https://intranet/",
    "https://example.com./",
    // IP addresses in every notation the URL parser normalises
    "https://127.0.0.1/",
    "https://169.254.169.254/latest/meta-data",
    "https://2130706433/",
    "https://0x7f.1/",
    "https://127.1/",
    "https://0177.0.0.1/",
    "https://8.8.8.8/",
    "https://[::1]/",
    "https://[::ffff:127.0.0.1]/",
    // malformed
    "https://exam ple.com",
    "https://example.com/\nSet-Cookie: x=1",
    "not a url",
    "",
  ])("rejects %j", (bad) => {
    expect(safeExternalUrl(bad)).toBeNull();
  });

  it("rejects control characters and null bytes", () => {
    expect(safeExternalUrl(`https://example.com/${String.fromCharCode(0)}`)).toBeNull();
    expect(safeExternalUrl(`https://exa${String.fromCharCode(9)}mple.com`)).toBeNull();
  });

  it("rejects non-strings and over-long values", () => {
    for (const bad of [null, undefined, 5, {}, ["https://example.com"]]) {
      expect(safeExternalUrl(bad)).toBeNull();
    }
    expect(safeExternalUrl(`https://example.com/${"a".repeat(2100)}`)).toBeNull();
  });
});

describe("describeExternalUrl", () => {
  it("returns the hostname and recognises well-known platforms exactly", () => {
    expect(describeExternalUrl("https://farcaster.xyz/a")).toMatchObject({
      hostname: "farcaster.xyz",
      isKnownPlatform: true,
      isPunycode: false,
    });
    expect(describeExternalUrl("https://sub.github.com/x")?.isKnownPlatform).toBe(true);
  });

  it("does not label lookalike domains as known platforms", () => {
    for (const lookalike of [
      "https://farcaster.xyz.evil.example.net/",
      "https://notfarcaster.xyz/",
      "https://farcaster.xyz-login.com/",
      "https://github.com.evil.io/",
    ]) {
      expect(describeExternalUrl(lookalike)?.isKnownPlatform, lookalike).toBe(false);
    }
  });

  it("flags internationalised domains (punycode) so the UI can warn about homographs", () => {
    const cyrillicA = String.fromCodePoint(0x430);
    const info = describeExternalUrl(`https://${cyrillicA}pple.com/`);
    expect(info?.isPunycode).toBe(true);
    expect(info?.hostname.startsWith("xn--")).toBe(true);
    expect(info?.isKnownPlatform).toBe(false);
  });

  it("returns null for anything safeExternalUrl rejects", () => {
    expect(describeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(describeExternalUrl("https://localhost./")).toBeNull();
  });
});
