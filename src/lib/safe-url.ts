/**
 * Links in token metadata come from token creators and are untrusted.
 *
 * `safeExternalUrl` answers one narrow question: "is this a plain, ordinary web link that cannot
 * run script or carry credentials, and does not point at this machine or a private network?"
 * It returns the normalised URL, or null (render plain text or nothing).
 *
 * It does NOT answer "is this site trustworthy?". Phishing and lookalike domains pass it, because
 * they are ordinary https links. Show the hostname prominently, never auto-open links, and use
 * `describeExternalUrl` to flag punycode hosts and to recognise well-known platforms.
 *
 * Allowed: absolute https URLs on the default port, with a real public-looking hostname.
 * Rejected: javascript:, data:, vbscript:, file:, http:, protocol-relative, credentials, other
 * ports, IP literals (in any notation), localhost and private/reserved names (including a
 * trailing-dot form like "localhost."), numeric top-level domains, control characters and spaces,
 * overly long strings.
 *
 * Callers must still render with rel="noopener noreferrer nofollow" and target="_blank"
 * (ESLint enforces the first part).
 */
const MAX_LENGTH = 2048;

/** Top-level names that are reserved or used for private networks and local resolution. */
const BLOCKED_TLDS = new Set([
  "localhost",
  "local",
  "internal",
  "lan",
  "home",
  "corp",
  "intranet",
  "private",
  "test",
  "invalid",
  "example",
  "onion",
  "arpa", // covers home.arpa and reverse-DNS names
]);

/**
 * Platforms whose links a token page commonly carries. Used ONLY to label a link as a recognised
 * platform in the UI. Owner-reviewed list: add or remove entries deliberately.
 */
const KNOWN_PLATFORMS = [
  "farcaster.xyz",
  "warpcast.com",
  "x.com",
  "twitter.com",
  "github.com",
  "t.me",
];

/** True if any character is a control character, a space, or DEL (codes 0x00-0x20 and 0x7f). */
function hasControlOrSpace(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function safeExternalUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  if (input.length === 0 || input.length > MAX_LENGTH || hasControlOrSpace(input.trim())) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }

  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port !== "") return null; // the URL parser drops the default port (443)

  const host = url.hostname.toLowerCase();
  if (host.startsWith("[")) return null; // IPv6 literal
  if (host.endsWith(".")) return null; // absolute-name form, e.g. "localhost." bypasses name checks
  const labels = host.split(".");
  if (labels.length < 2) return null; // bare names such as "intranet"

  const tld = labels[labels.length - 1];
  if (BLOCKED_TLDS.has(tld)) return null;
  // IPv4 in any notation is normalised to dotted decimal by the URL parser, leaving a numeric last
  // label. A real top-level domain is never all digits.
  if (/^\d+$/.test(tld)) return null;

  return url.href;
}

export interface ExternalUrlInfo {
  href: string;
  /** Hostname as the browser will use it (punycode for non-ASCII domains). */
  hostname: string;
  /** True if any label is punycode ("xn--"): the domain contains non-ASCII characters. */
  isPunycode: boolean;
  /** True if the host is, or is a subdomain of, a platform in KNOWN_PLATFORMS. A label, not trust. */
  isKnownPlatform: boolean;
}

/** `safeExternalUrl` plus facts the UI can show next to the link. Returns null if not allowed. */
export function describeExternalUrl(input: unknown): ExternalUrlInfo | null {
  const href = safeExternalUrl(input);
  if (!href) return null;
  const hostname = new URL(href).hostname;
  return {
    href,
    hostname,
    isPunycode: hostname.split(".").some((label) => label.startsWith("xn--")),
    isKnownPlatform: KNOWN_PLATFORMS.some((d) => hostname === d || hostname.endsWith(`.${d}`)),
  };
}
