import { safeExternalUrl } from "./safe-url";

/**
 * Token logos. The Clanker API's `img_url` is chosen by the token's creator, so it is untrusted
 * third-party content. Only an image URL on one of these exact hosts is ever shown; anything else
 * becomes null and the card shows its neutral placeholder. The same list is the page CSP's
 * `img-src` (src/server/security/csp.ts), so a URL that slipped past this filter still could not
 * load. Owner-reviewed list: add or remove hosts deliberately, in a reviewed change.
 *
 * - clankerworld.mypinata.cloud: Clanker's own IPFS gateway; most tokens in recorded responses.
 * - imagedelivery.net: Cloudflare Images, seen in recorded responses (Farcaster-launched tokens).
 * - ipfs.io: the public IPFS gateway, used only for ipfs:// URIs and /ipfs/ paths on other gateways.
 *
 * An <img> cannot run script (an SVG loaded as an image runs none), and cards load it with
 * `referrerPolicy="no-referrer"`. The image host does see the visitor's IP address and browser,
 * which is why the list is short rather than every https host.
 */
export const TOKEN_IMAGE_HOSTS = [
  "clankerworld.mypinata.cloud",
  "imagedelivery.net",
  "ipfs.io",
] as const;

const IPFS_GATEWAY = "https://ipfs.io/ipfs/";
const MAX_LENGTH = 2048;

/** CIDv0 (base58 "Qm...") or a CIDv1 in base32 ("b..."), the two forms gateways accept in paths. */
const CID = /^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{20,100})$/;
/** A file path inside an IPFS directory: plain segments only, nothing that could climb out. */
const SEGMENT = /^[A-Za-z0-9._-]{1,128}$/;

function ipfsPath(parts: string[]): string | null {
  const [cid, ...rest] = parts;
  if (!cid || !CID.test(cid)) return null;
  if (rest.length > 8) return null;
  for (const s of rest) if (!SEGMENT.test(s) || s === "." || s === "..") return null;
  return IPFS_GATEWAY + [cid, ...rest].join("/");
}

/** The URL to load a token's logo from, or null (no logo, or not one this app will load). */
export function tokenImageUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (raw.length === 0 || raw.length > MAX_LENGTH) return null;

  if (raw.toLowerCase().startsWith("ipfs://")) {
    const parts = raw.slice("ipfs://".length).split("/");
    if (parts[0] === "ipfs") parts.shift(); // ipfs://ipfs/<cid>
    return ipfsPath(parts.filter((p, i) => p !== "" || i === 0));
  }

  const safe = safeExternalUrl(raw);
  if (!safe) return null;
  const url = new URL(safe);
  if ((TOKEN_IMAGE_HOSTS as readonly string[]).includes(url.hostname)) return url.href;

  // Another IPFS gateway: the content address is the same everywhere, so load it from ipfs.io.
  if (url.search === "" && url.pathname.startsWith("/ipfs/")) {
    return ipfsPath(url.pathname.slice("/ipfs/".length).replace(/\/$/, "").split("/"));
  }
  return null;
}
