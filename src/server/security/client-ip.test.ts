import { describe, expect, it } from "vitest";
import { canonicalClientKey, getClientKey, ProxyConfigError, SHARED_KEY } from "./client-ip";

const h = (init: Record<string, string>) => new Headers(init);
const key = (headers: Record<string, string>, trusted?: string, env = "development") =>
  getClientKey(h(headers), trusted, env);

describe("getClientKey configuration", () => {
  it("ignores forwarded headers unless a trusted header is configured (anti-spoofing)", () => {
    expect(key({ "x-forwarded-for": "1.2.3.4" }, undefined)).toBe(SHARED_KEY);
  });

  it("fails loudly in production when TRUSTED_PROXY_HEADER is not set", () => {
    expect(() => key({}, undefined, "production")).toThrow(ProxyConfigError);
    expect(() => key({}, "  ", "production")).toThrow(ProxyConfigError);
  });

  it("'none' is an explicit acknowledgement of a single shared bucket, in any environment", () => {
    expect(key({ "x-real-ip": "1.2.3.4" }, "none", "production")).toBe(SHARED_KEY);
    expect(key({ "x-real-ip": "1.2.3.4" }, "NONE", "production")).toBe(SHARED_KEY);
  });

  it("uses the configured trusted header", () => {
    expect(key({ "x-real-ip": "203.0.113.7" }, "x-real-ip", "production")).toBe("v4:203.0.113.7");
  });

  it("takes the LAST entry so client-supplied prefixes cannot choose the key", () => {
    const headers = { "x-forwarded-for": "6.6.6.6, 7.7.7.7, 203.0.113.9" };
    expect(key(headers, "x-forwarded-for")).toBe("v4:203.0.113.9");
  });

  it("falls back to the shared bucket for missing, malformed or oversized values", () => {
    expect(key({}, "x-real-ip")).toBe(SHARED_KEY);
    expect(key({ "x-real-ip": "<script>" }, "x-real-ip")).toBe(SHARED_KEY);
    expect(key({ "x-real-ip": "1".repeat(600) }, "x-real-ip")).toBe(SHARED_KEY);
  });
});

describe("canonicalClientKey (anti-bypass)", () => {
  it("strips ports so one client cannot mint a new identity per source port", () => {
    const keys = ["1.1.1.1", "1.1.1.1:40001", "1.1.1.1:40002", "  1.1.1.1:1 "].map(
      canonicalClientKey,
    );
    expect(new Set(keys)).toEqual(new Set(["v4:1.1.1.1"]));
    expect(canonicalClientKey("[2001:db8::1]:443")).toBe(canonicalClientKey("2001:db8::1"));
  });

  it("keys IPv6 by /64 so one allocation is one identity", () => {
    const a = canonicalClientKey("2001:db8:1:1::1");
    const b = canonicalClientKey("2001:db8:1:1:ffff:ffff:ffff:ffff");
    const c = canonicalClientKey("2001:0DB8:0001:0001:0000:0000:0000:0002");
    expect(a).toBe("v6/64:2001:db8:1:1");
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(canonicalClientKey("2001:db8:1:2::1")).not.toBe(a);
  });

  it("treats IPv4-mapped IPv6 as the same client as the IPv4 address", () => {
    expect(canonicalClientKey("::ffff:203.0.113.5")).toBe("v4:203.0.113.5");
    expect(canonicalClientKey("::ffff:cb00:7105")).toBe("v4:203.0.113.5");
  });

  it.each([
    "",
    "abc",
    "....",
    "::::",
    "1.2.3",
    "1.2.3.4.5",
    "256.1.1.1",
    "01.2.3.4",
    "1.2.3.4/24",
    "fe80::1%eth0",
    "2001:db8::1::2",
    "2001:db8:1:2:3:4:5:6:7",
    "1.2.3.4:99999999",
    "<script>",
    "1.2.\n3.4",
  ])("rejects %j", (bad) => expect(canonicalClientKey(bad)).toBeNull());

  it("cannot be forced into the same bucket as a different real client", () => {
    expect(canonicalClientKey("1.1.1.1")).not.toBe(canonicalClientKey("1.1.1.2"));
  });
});
