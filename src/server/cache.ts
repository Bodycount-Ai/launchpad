import "server-only";

export type Loaded<T, E> = { ok: true; value: T } | { ok: false; error: E };
export type Cached<T, E> =
  | { ok: true; value: T; stale: boolean; fetchedAt: number; staleCause?: E }
  | { ok: false; error: E };

export interface CacheOptions<E> {
  /** Hard cap on stored entries. The oldest entry is evicted first. */
  maxEntries: number;
  /** How long a value is served without asking the source again. */
  ttlMs: number;
  /** After ttl, a value may still be served (marked stale) only if the source is failing. */
  staleOnErrorMs: number;
  /**
   * Whether a failure may be covered by an old value. Defaults to every failure. Use it so only
   * temporary outages are covered: a definitive answer (not found, invalid data) must surface.
   */
  serveStaleOn?: (error: E) => boolean;
  now?: () => number;
  /**
   * Whether callers asking for the same key at the same time share one load. Off on Cloudflare
   * Workers, where a promise started by one request can't be finished in another (the second
   * request would hang), so each request loads for itself there.
   */
  shareInflight?: boolean;
}

/** Cloudflare Workers says so in `navigator.userAgent`. */
export function onCloudflareWorkers(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
}

interface Entry<T> {
  value: T;
  fetchedAt: number;
}

/**
 * Small in-memory cache: bounded, TTL based, with request coalescing (concurrent callers for one
 * key share a single load) and stale-while-error. Only successes are stored. Per process: serverless
 * instances do not share it (documented in docs/SECURITY.md).
 *
 * Keys must be built from validated input only; keys over 256 characters are refused so a caller
 * cannot grow memory with long keys.
 */
export function createCache<T, E>({
  maxEntries,
  ttlMs,
  staleOnErrorMs,
  serveStaleOn = () => true,
  now = Date.now,
  shareInflight = !onCloudflareWorkers(),
}: CacheOptions<E>) {
  const entries = new Map<string, Entry<T>>();
  const inflight = new Map<string, Promise<Cached<T, E>>>();

  function store(key: string, entry: Entry<T>) {
    entries.delete(key); // re-insert so insertion order = age
    entries.set(key, entry);
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  async function load(key: string, loader: () => Promise<Loaded<T, E>>): Promise<Cached<T, E>> {
    const result = await loader();
    if (result.ok) {
      const fetchedAt = now();
      store(key, { value: result.value, fetchedAt });
      return { ok: true, value: result.value, stale: false, fetchedAt };
    }
    const old = entries.get(key);
    if (old && serveStaleOn(result.error) && now() - old.fetchedAt <= ttlMs + staleOnErrorMs) {
      return {
        ok: true,
        value: old.value,
        stale: true,
        fetchedAt: old.fetchedAt,
        staleCause: result.error,
      };
    }
    entries.delete(key);
    return { ok: false, error: result.error };
  }

  return {
    async get(key: string, loader: () => Promise<Loaded<T, E>>): Promise<Cached<T, E>> {
      if (key.length > 256) throw new Error("cache key too long");
      const hit = entries.get(key);
      if (hit && now() - hit.fetchedAt < ttlMs) {
        return { ok: true, value: hit.value, stale: false, fetchedAt: hit.fetchedAt };
      }
      if (!shareInflight) return load(key, loader);
      const pending = inflight.get(key);
      if (pending) return pending;
      const promise = load(key, loader).finally(() => inflight.delete(key));
      inflight.set(key, promise);
      return promise;
    },
    size: () => entries.size,
  };
}
