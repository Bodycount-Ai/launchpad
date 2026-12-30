import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { SITE } from "@/lib/site";

/**
 * Where a new Solana coin's picture and metadata file live: Cloudflare Workers KV (free plan), in
 * the namespace bound to the Worker as SOLANA_FILES, one entry per file named
 * `solana/<mint>/<file>`. This site serves them publicly at /api/sol/file/<mint>/<file>. Wallets,
 * Jupiter and explorers read the metadata file from that link, which is written into the coin's
 * on-chain metadata and can never change afterwards (the update authority is burned), so the link
 * always uses the live site's address and files are never overwritten.
 */

export const SOLANA_FILES_BINDING = "SOLANA_FILES";

/** The part of a Workers KV namespace this module uses. */
export interface KvFiles {
  getWithMetadata(
    key: string,
    type: "arrayBuffer",
  ): Promise<{ value: ArrayBuffer | null; metadata: unknown }>;
  put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { metadata?: Record<string, string> },
  ): Promise<void>;
}

export type StoredFile = { bytes: Uint8Array; type: string };

export interface CoinStore {
  /** Saves bytes publicly at this path and returns the public https link. Never overwrites. */
  put(path: string, bytes: Uint8Array, contentType: string): Promise<string>;
  /** Reads a stored file back, or null. */
  get(path: string): Promise<StoredFile | null>;
  /** The origin its public links start with. */
  origin: string;
}

const BASE58 = "[1-9A-HJ-NP-Za-km-z]{32,44}";
/** The only paths stored: a coin's logo and its metadata file. */
export const FILE_PATH = new RegExp(
  `^solana/(${BASE58})/(logo\\.(?:png|jpg|webp|gif)|metadata\\.json)$`,
);
const TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  json: "application/json",
};

/** The content type a stored path must have (by its extension). */
export function typeForPath(path: string): string | null {
  if (!FILE_PATH.test(path)) return null;
  return TYPES[path.split(".").at(-1)!] ?? null;
}

/** The live site's origin, unless SOLANA_PUBLIC_ORIGIN names another https origin. */
export function filesOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.SOLANA_PUBLIC_ORIGIN?.trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" && u.pathname === "/" && !u.search && !u.username)
        return u.origin;
    } catch {
      // fall through to the live site
    }
  }
  return SITE.url;
}

export function fileLink(origin: string, path: string): string {
  return `${origin}/api/sol/file/${path.slice("solana/".length)}`;
}

/** The stored path a public link points at, if it is one of this store's links. */
export function pathFromLink(link: unknown, origin: string): string | null {
  if (typeof link !== "string") return null;
  try {
    const u = new URL(link);
    if (u.origin !== origin || u.search || u.hash || u.username) return null;
    const m = /^\/api\/sol\/file\/(.+)$/.exec(u.pathname);
    const path = m ? `solana/${m[1]}` : null;
    return path && FILE_PATH.test(path) ? path : null;
  } catch {
    return null;
  }
}

export function kvCoinStore(kv: KvFiles, origin: string): CoinStore {
  return {
    origin,
    async put(path, bytes, contentType) {
      if (typeForPath(path) !== contentType) throw new Error("refused file");
      const existing = await kv.getWithMetadata(path, "arrayBuffer");
      if (existing.value !== null) throw new Error("file exists");
      await kv.put(path, bytes, { metadata: { type: contentType } });
      return fileLink(origin, path);
    },
    async get(path) {
      const type = typeForPath(path);
      if (!type) return null;
      const { value, metadata } = await kv.getWithMetadata(path, "arrayBuffer");
      if (value === null) return null;
      const stored = (metadata as { type?: unknown } | null)?.type;
      if (stored !== type) return null;
      return { bytes: new Uint8Array(value), type };
    },
  };
}

/** The Worker's SOLANA_FILES namespace, or null when there is none (or not on Cloudflare). */
export function solanaFilesKv(): KvFiles | null {
  try {
    const kv = (getCloudflareContext().env as Record<string, unknown>)[SOLANA_FILES_BINDING];
    return kv && typeof (kv as KvFiles).getWithMetadata === "function" ? (kv as KvFiles) : null;
  } catch {
    return null;
  }
}

/** This deployment's coin store, or null when no namespace is bound. */
export function solanaCoinStore(): CoinStore | null {
  const kv = solanaFilesKv();
  return kv ? kvCoinStore(kv, filesOrigin()) : null;
}
