import { SITE } from "@/lib/site";

/**
 * "Open this page in your wallet app" links, for phone browsers (Safari, Chrome) that have no wallet
 * inside them. Each link is the wallet maker's own documented link that opens a web page in the
 * app's built-in browser, where Bodycount AI's normal wallet connection works. No wallet library,
 * no new connection and nothing sent: it is an ordinary link.
 *
 * The page points at Bodycount AI's own address (SITE.url), or at one of its own other addresses
 * when the page is open there (SITE_ORIGINS, such as the Solana test site), never at any other host
 * the browser reports, so a link can only ever open this site. Only the path and query of the current page are
 * kept; anything that does not look like one falls back to the home page.
 *
 * Formats, checked against each maker's docs on 28 Dec 2026:
 * - MetaMask: https://link.metamask.io/dapp/{address without https://}
 * - Coinbase Wallet: https://go.cb-w.com/dapp?cb_url={percent-encoded address}
 * - Phantom: https://phantom.com/ul/browse/{percent-encoded address}?ref={percent-encoded site}
 * - Solflare (Solana only, checked 29 Dec 2026):
 *   https://solflare.com/ul/v1/browse/{percent-encoded address}?ref={percent-encoded site}
 */

export interface WalletAppLink {
  id: "metamask" | "coinbase" | "phantom" | "solflare";
  name: string;
  href: string;
}

/** Bodycount AI's own address. Any other origin falls back to it. */
export const SITE_ORIGINS: readonly string[] = [new URL(SITE.url).origin];

/** Bodycount's own Cloudflare Workers addresses (the live Worker and its Solana test Worker). */
const WORKER_ORIGIN = /^https:\/\/bodycount(?:-solana-test)?\.[a-z0-9-]+\.workers\.dev$/;

/** The origin to open: the current one if it is one of this site's own, otherwise SITE.url's. */
export function siteOrigin(current?: string | null): string {
  return current && (SITE_ORIGINS.includes(current) || WORKER_ORIGIN.test(current))
    ? current
    : new URL(SITE.url).origin;
}

/** The page to open: this site's address plus the current path and query, or the home page. */
export function sitePageUrl(
  pathAndQuery: string | null | undefined,
  currentOrigin?: string | null,
): string {
  const base = new URL(siteOrigin(currentOrigin));
  const raw = typeof pathAndQuery === "string" ? pathAndQuery : "/";
  // A real path starts with one "/" (never "//", which would name another host) and is short.
  if (!/^\/(?!\/)/.test(raw) || raw.length > 512 || /[\s\\]/.test(raw)) return base.href;
  const url = new URL(raw, base);
  if (url.origin !== base.origin) return base.href;
  url.hash = "";
  return url.href;
}

export function walletAppLinks(
  pathAndQuery: string | null | undefined,
  currentOrigin?: string | null,
): WalletAppLink[] {
  const page = sitePageUrl(pathAndQuery, currentOrigin);
  const encoded = encodeURIComponent(page);
  const withoutScheme = page.replace(/^https:\/\//, "");
  return [
    { id: "metamask", name: "MetaMask", href: `https://link.metamask.io/dapp/${withoutScheme}` },
    {
      id: "coinbase",
      name: "Coinbase Wallet",
      href: `https://go.cb-w.com/dapp?cb_url=${encoded}`,
    },
    {
      id: "phantom",
      name: "Phantom",
      href: `https://phantom.com/ul/browse/${encoded}?ref=${encodeURIComponent(new URL(page).origin)}`,
    },
  ];
}

/** The Solana wallets' versions of the same links, for the Solana side of the site. */
export function solanaWalletAppLinks(
  pathAndQuery: string | null | undefined,
  currentOrigin?: string | null,
): WalletAppLink[] {
  const page = sitePageUrl(pathAndQuery, currentOrigin);
  const encoded = encodeURIComponent(page);
  const ref = encodeURIComponent(new URL(page).origin);
  return [
    { id: "phantom", name: "Phantom", href: `https://phantom.com/ul/browse/${encoded}?ref=${ref}` },
    {
      id: "solflare",
      name: "Solflare",
      href: `https://solflare.com/ul/v1/browse/${encoded}?ref=${ref}`,
    },
  ];
}
