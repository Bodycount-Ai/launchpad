import "server-only";
import type { SolanaCoin } from "./reads";
import { safeExternalUrl } from "@/lib/safe-url";
import { pathFromLink, type CoinStore, type StoredFile } from "./storage";

/**
 * A Solana coin's picture, read from Bodycount's own store through the metadata file its on-chain
 * link names, so Bodycount can show it from its own address (the page CSP loads images from
 * 'self'). Only this store's own links for that same coin are followed, and nothing is fetched.
 */

const MAX_BYTES = 1_500_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export type Picture = StoredFile;

const forMint = (path: string | null, mint: string) =>
  path !== null && path.startsWith(`solana/${mint}/`) ? path : null;

export async function solanaCoinPicture(
  coin: Pick<SolanaCoin, "mint" | "uri">,
  store: CoinStore | null,
): Promise<Picture | null> {
  if (!store) return null;
  const metaPath = forMint(pathFromLink(coin.uri, store.origin), coin.mint);
  if (!metaPath?.endsWith("/metadata.json")) return null;
  try {
    const meta = await store.get(metaPath);
    if (!meta || meta.bytes.byteLength > 20_000) return null;
    const image = (JSON.parse(new TextDecoder().decode(meta.bytes)) as { image?: unknown }).image;
    const imagePath = forMint(pathFromLink(image, store.origin), coin.mint);
    if (!imagePath || imagePath.endsWith(".json")) return null;
    const pic = await store.get(imagePath);
    if (!pic || !IMAGE_TYPES.has(pic.type) || pic.bytes.byteLength > MAX_BYTES) return null;
    return pic;
  } catch {
    return null;
  }
}

export type SolanaCoinLinks = {
  website: string | null;
  x: string | null;
  telegram: string | null;
  github: string | null;
};

const LINK_HOSTS: Record<keyof SolanaCoinLinks, readonly string[] | null> = {
  website: null,
  x: ["x.com", "www.x.com", "twitter.com", "www.twitter.com"],
  telegram: ["t.me", "telegram.me"],
  github: ["github.com", "www.github.com"],
};

/**
 * The social links the launcher gave, read from the coin's metadata file in Bodycount's own store
 * (the same file its on-chain link names). Each is checked again: https only, and X, Telegram and
 * GitHub only on their own sites. Null when the coin has no stored metadata file.
 */
export async function solanaCoinLinks(
  coin: Pick<SolanaCoin, "mint" | "uri">,
  store: CoinStore | null,
): Promise<SolanaCoinLinks | null> {
  if (!store) return null;
  const metaPath = forMint(pathFromLink(coin.uri, store.origin), coin.mint);
  if (!metaPath?.endsWith("/metadata.json")) return null;
  try {
    const meta = await store.get(metaPath);
    if (!meta || meta.bytes.byteLength > 20_000) return null;
    const ext = (JSON.parse(new TextDecoder().decode(meta.bytes)) as { extensions?: unknown })
      .extensions;
    const raw = ext && typeof ext === "object" ? (ext as Record<string, unknown>) : {};
    const pick = (key: keyof SolanaCoinLinks, field: string) =>
      cleanSocialLink(raw[field], LINK_HOSTS[key]);
    return {
      website: pick("website", "website"),
      x: pick("x", "twitter"),
      telegram: pick("telegram", "telegram"),
      github: pick("github", "github"),
    };
  } catch {
    return null;
  }
}

function cleanSocialLink(input: unknown, hosts: readonly string[] | null): string | null {
  if (typeof input !== "string" || input.length > 300) return null;
  const url = safeExternalUrl(input.trim());
  if (!url || !url.startsWith("https://")) return null;
  if (hosts && !hosts.includes(new URL(url).hostname.toLowerCase())) return null;
  return url;
}
