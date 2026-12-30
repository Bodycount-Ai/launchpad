import "server-only";

import { isIP } from "node:net";

/**
 * Identify the caller for rate limiting.
 *
 * Forwarded-IP headers are attacker-controlled unless a trusted proxy overwrites them, so we
 * only read one when the operator names it in TRUSTED_PROXY_HEADER (for example `x-real-ip`,
 * matching the host platform's documented behaviour).
 *
 * Configuration is explicit and fails loudly:
 * - `TRUSTED_PROXY_HEADER=<header name>`: use that header. We take the LAST entry of a comma
 *   list, because a trusted proxy appends the address it saw (anything earlier is
 *   client-supplied). This is only correct with exactly one trusted proxy hop.
 * - `TRUSTED_PROXY_HEADER=none`: acknowledge that no trustworthy client address exists. All
 *   callers then share ONE bucket, so a single client can exhaust it for everyone.
 * - unset: shared bucket in development/test; in production an error (misconfiguration must not
 *   silently become a denial-of-service weakness).
 *
 * Keys are canonical: ports are removed, IPv4-mapped IPv6 becomes IPv4, and IPv6 is keyed by its
 * /64 prefix so an attacker cannot mint endless identities from one allocation.
 */
export const SHARED_KEY = "shared";

export class ProxyConfigError extends Error {
  constructor() {
    super(
      "TRUSTED_PROXY_HEADER is not set. Set it to the header your host uses for the client IP, " +
        "or to 'none' to accept a single shared rate-limit bucket. See docs/SECURITY.md.",
    );
    this.name = "ProxyConfigError";
  }
}

const MAX_HEADER_LENGTH = 512;

function stripPort(value: string): string {
  const bracketed = /^\[([0-9a-fA-F:.]+)\](?::\d{1,5})?$/.exec(value);
  if (bracketed) return bracketed[1];
  const v4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(value);
  return v4WithPort ? v4WithPort[1] : value;
}

function canonicalV4(ip: string): string | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^(0|[1-9]\d{0,2})$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums.join(".") : null;
}

/** Expand an IPv6 address to 8 hextets (numbers). Returns null if malformed. */
function expandV6(ip: string): number[] | null {
  let text = ip.toLowerCase();
  const dot = text.lastIndexOf(".");
  if (dot !== -1) {
    const colon = text.lastIndexOf(":");
    const v4 = canonicalV4(text.slice(colon + 1));
    if (!v4) return null;
    const [a, b, c, d] = v4.split(".").map(Number);
    text = `${text.slice(0, colon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 1 && missing !== 0) || missing < (halves.length === 2 ? 1 : 0))
    return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return nums.every((n) => Number.isInteger(n)) ? nums : null;
}

/** Canonical rate-limit key for an address string, or null if it is not a valid IP. */
export function canonicalClientKey(raw: string): string | null {
  const candidate = stripPort(raw.trim());
  if (candidate.includes("%")) return null; // zone ids are not client identities
  const family = isIP(candidate);
  if (family === 4) {
    const v4 = canonicalV4(candidate);
    return v4 ? `v4:${v4}` : null;
  }
  if (family === 6) {
    const groups = expandV6(candidate);
    if (!groups) return null;
    const isMappedV4 = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
    if (isMappedV4) {
      const v4 = [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
      return `v4:${v4}`;
    }
    return `v6/64:${groups
      .slice(0, 4)
      .map((g) => g.toString(16))
      .join(":")}`;
  }
  return null;
}

export function getClientKey(
  headers: Headers,
  trustedHeader: string | undefined = process.env.TRUSTED_PROXY_HEADER,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): string {
  const configured = trustedHeader?.trim();
  if (!configured) {
    if (nodeEnv === "production") throw new ProxyConfigError();
    return SHARED_KEY;
  }
  if (configured.toLowerCase() === "none") return SHARED_KEY;

  const raw = headers.get(configured);
  if (!raw || raw.length > MAX_HEADER_LENGTH) return SHARED_KEY;
  const last = raw.split(",").pop() ?? "";
  return canonicalClientKey(last) ?? SHARED_KEY;
}
