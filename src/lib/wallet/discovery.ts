import { sanitizeDisplayText } from "@/lib/sanitize";
import { isProvider, type Eip1193Provider } from "./rpc";

/** A wallet we can offer. The provider is held privately by the controller, never rendered. */
export interface WalletOption {
  /** The EIP-6963 `uuid`, or `legacy` for an unannounced `window.ethereum`. */
  id: string;
  name: string;
  rdns: string | null;
}

export interface DiscoveredWallet extends WalletOption {
  provider: Eip1193Provider;
}

/** At most this many distinct wallets are kept, so a page script cannot flood the list. */
export const MAX_WALLETS = 16;
export const LEGACY_WALLET_ID = "legacy";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** A reverse-DNS name: at least two dot-separated DNS labels (EIP-6963 requires a valid domain). */
const RDNS =
  /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/**
 * Validate one EIP-6963 announcement (`event.detail`). Everything in it is untrusted page data:
 * the uuid must be a UUIDv4, the rdns a valid domain, the name is cleaned and capped, and the
 * provider must have the EIP-1193 surface we use. The `icon` is deliberately ignored (a data URI
 * we have no need to render, and the CSP allows images from data: URIs). Returns null when
 * anything does not hold.
 */
export function parseAnnouncement(detail: unknown): DiscoveredWallet | null {
  if (typeof detail !== "object" || detail === null) return null;
  const { info, provider } = detail as { info?: unknown; provider?: unknown };
  if (typeof info !== "object" || info === null || !isProvider(provider)) return null;
  const { uuid, name, rdns } = info as Record<string, unknown>;
  if (typeof uuid !== "string" || !UUID_V4.test(uuid)) return null;
  if (typeof rdns !== "string" || !RDNS.test(rdns)) return null;
  const cleaned = sanitizeDisplayText(name, 40).trim();
  return {
    id: uuid.toLowerCase(),
    name: cleaned || "Unnamed wallet",
    rdns: rdns.toLowerCase(),
    provider,
  };
}

export interface WalletWindow {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
  dispatchEvent(event: Event): boolean;
  ethereum?: unknown;
}

export interface Discovery {
  /** Current wallets, in the order first seen. EIP-6963 wallets only. */
  list(): readonly DiscoveredWallet[];
  /** Ask wallets to announce again (they may have loaded after the first request). */
  requestAnnouncements(): void;
  /** Listen for changes. Returns an unsubscribe for the callback only, never the page listener. */
  subscribe(callback: () => void): () => void;
  /** Tests only: the app keeps its page listener for the page's lifetime, as EIP-6963 requires. */
  dispose(): void;
}

/**
 * EIP-6963 discovery. The announce listener is added first, then the request event is
 * dispatched, as the EIP requires; the listener lives as long as the page. The first announcement
 * for a uuid wins: a later one with the same uuid but a different provider object is ignored, so
 * an impostor cannot take over an announced wallet (the EIP's tampering guidance).
 */
export function createDiscovery(win: WalletWindow): Discovery {
  const wallets = new Map<string, DiscoveredWallet>();
  const subscribers = new Set<() => void>();
  let snapshot: readonly DiscoveredWallet[] = [];

  const onAnnounce = (event: Event) => {
    const wallet = parseAnnouncement((event as CustomEvent).detail);
    if (!wallet || wallets.has(wallet.id) || wallets.size >= MAX_WALLETS) return;
    wallets.set(wallet.id, wallet);
    snapshot = [...wallets.values()];
    for (const cb of [...subscribers]) cb();
  };

  win.addEventListener("eip6963:announceProvider", onAnnounce);
  const requestAnnouncements = () => win.dispatchEvent(new Event("eip6963:requestProvider"));
  requestAnnouncements();

  return {
    list: () => snapshot,
    requestAnnouncements,
    subscribe(callback) {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
    dispose() {
      win.removeEventListener("eip6963:announceProvider", onAnnounce);
      subscribers.clear();
    },
  };
}

/**
 * The legacy fail-over EIP-6963 recommends only when discovery finds nothing: the single
 * `window.ethereum`, if it looks like a provider. It has no trustworthy name.
 */
export function legacyWallet(win: WalletWindow): DiscoveredWallet | null {
  return isProvider(win.ethereum)
    ? { id: LEGACY_WALLET_ID, name: "Browser wallet", rdns: null, provider: win.ethereum }
    : null;
}
