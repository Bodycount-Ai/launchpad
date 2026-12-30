import "server-only";

/**
 * Small in-memory fixed-window rate limiter.
 *
 * LIMITATION (see docs/SECURITY.md): state lives in one server process. On serverless
 * hosting each instance has its own counters, so this is a best-effort abuse brake, not a
 * hard global guarantee. It cannot stop a distributed attack; use platform/WAF limits for that.
 */

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window resets (use for `Retry-After`). */
  retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  /** Max requests per key per window. */
  limit: number;
  windowMs: number;
  /** Hard cap on tracked keys so an attacker cannot exhaust memory with unique keys. */
  maxKeys?: number;
  now?: () => number;
}

export function createRateLimiter({
  limit,
  windowMs,
  maxKeys = 10_000,
  now = Date.now,
}: RateLimiterOptions) {
  const windows = new Map<string, { start: number; count: number }>();
  let lastPrune = Number.NEGATIVE_INFINITY;
  /** Scanning every key is O(n); do it at most this often even under a unique-key flood. */
  const PRUNE_INTERVAL_MS = 1_000;

  function prune(t: number) {
    lastPrune = t;
    for (const [key, w] of windows) {
      if (t - w.start >= windowMs) windows.delete(key);
    }
  }

  return {
    check(key: string): RateLimitResult {
      const t = now();
      let w = windows.get(key);

      if (!w || t - w.start >= windowMs) {
        if (!w && windows.size >= maxKeys) {
          if (t - lastPrune >= PRUNE_INTERVAL_MS) prune(t);
          // Still full of live windows: fail closed for unknown keys instead of growing.
          if (windows.size >= maxKeys) {
            return {
              allowed: false,
              limit,
              remaining: 0,
              retryAfterSeconds: Math.ceil(windowMs / 1000),
            };
          }
        }
        w = { start: t, count: 0 };
        windows.set(key, w);
      }

      w.count += 1;
      const retryAfterSeconds = Math.max(1, Math.ceil((w.start + windowMs - t) / 1000));
      return {
        allowed: w.count <= limit,
        limit,
        remaining: Math.max(0, limit - w.count),
        retryAfterSeconds,
      };
    },
    /** Number of tracked keys (for tests/monitoring). */
    size: () => windows.size,
  };
}
