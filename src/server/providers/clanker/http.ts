import "server-only";

import type { ProviderErrorCode } from "../types";

/** The only host this module will ever call. Not configurable, so no env var can redirect it. */
export const CLANKER_ORIGIN = "https://www.clanker.world";

export type HttpResult =
  { ok: true; json: unknown } | { ok: false; code: ProviderErrorCode; retryAfterSeconds?: number };

export interface HttpClientOptions {
  /** Limit for one attempt. */
  timeoutMs: number;
  /**
   * Limit for the whole call, retries and waits included. A page render must not be held for
   * attempts x timeout + backoff (about 16 s with the old settings).
   */
  deadlineMs: number;
  maxBytes: number;
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** A Retry-After longer than this is not waited for; the caller gets rate_limited instead. */
  maxRetryAfterMs: number;
  breakerThreshold: number;
  breakerCooldownMs: number;
  /** Injected for tests. */
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
  now: () => number;
}

export const DEFAULT_HTTP_OPTIONS: HttpClientOptions = {
  timeoutMs: 4_000,
  deadlineMs: 8_000,
  maxBytes: 1_000_000,
  maxAttempts: 3,
  baseDelayMs: 250,
  maxDelayMs: 2_000,
  maxRetryAfterMs: 3_000,
  breakerThreshold: 5,
  breakerCooldownMs: 30_000,
  fetch: (input, init) => fetch(input, init),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
  now: Date.now,
};

class TooLarge extends Error {}

/** Read a body up to `maxBytes`, then stop. Never buffers an unbounded response. */
async function readLimited(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new TooLarge();
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new TooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(all);
}

function parseRetryAfter(value: string | null): number | null {
  if (!value || !/^\d{1,5}$/.test(value.trim())) return null; // HTTP-date form is not honoured
  return Number(value.trim());
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

/**
 * GET JSON from the Clanker API with a timeout, a size cap, bounded retries with exponential
 * backoff and jitter, and a circuit breaker. Only idempotent GETs are ever made.
 */
export function createClankerHttp(overrides: Partial<HttpClientOptions> = {}) {
  const o: HttpClientOptions = { ...DEFAULT_HTTP_OPTIONS, ...overrides };
  let consecutiveFailures = 0;
  let openUntil = 0;

  function recordFailure() {
    consecutiveFailures += 1;
    if (consecutiveFailures >= o.breakerThreshold) openUntil = o.now() + o.breakerCooldownMs;
  }

  async function attempt(
    url: string,
    timeoutMs: number,
  ): Promise<HttpResult & { retry?: boolean; waitMs?: number }> {
    let response: Response;
    try {
      response = await o.fetch(url, {
        method: "GET",
        headers: { accept: "application/json", "user-agent": "Bodycount/0.1" },
        // Never follow a redirect (it could send us to another host): a 3xx comes back as a
        // response and is refused below as a non-2xx. "manual", not "error": Cloudflare Workers
        // rejects redirect "error".
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { ok: false, code: "upstream_unavailable", retry: true };
    }

    const status = response.status;
    if (status === 429 || status === 503) {
      const seconds = parseRetryAfter(response.headers.get("retry-after"));
      void response.body?.cancel();
      const code = status === 429 ? "rate_limited" : "upstream_unavailable";
      if (seconds !== null && seconds * 1000 > o.maxRetryAfterMs) {
        return { ok: false, code, retryAfterSeconds: seconds }; // do not wait that long
      }
      return {
        ok: false,
        code,
        retryAfterSeconds: seconds ?? undefined,
        retry: true,
        waitMs: seconds === null ? undefined : seconds * 1000,
      };
    }
    if (RETRYABLE_STATUS.has(status)) {
      void response.body?.cancel();
      return { ok: false, code: "upstream_unavailable", retry: true };
    }
    if (status === 404) {
      void response.body?.cancel();
      return { ok: false, code: "not_found" };
    }
    if (status === 400) {
      void response.body?.cancel();
      return { ok: false, code: "invalid_request" };
    }
    if (status < 200 || status > 299) {
      void response.body?.cancel();
      return { ok: false, code: "upstream_unavailable" };
    }

    if (!/\bjson\b/i.test(response.headers.get("content-type") ?? "")) {
      void response.body?.cancel();
      return { ok: false, code: "invalid_upstream" };
    }
    try {
      const text = await readLimited(response, o.maxBytes);
      return { ok: true, json: JSON.parse(text) as unknown };
    } catch (error) {
      return {
        ok: false,
        code:
          error instanceof TooLarge || error instanceof SyntaxError
            ? "invalid_upstream"
            : "upstream_unavailable",
        retry: !(error instanceof TooLarge || error instanceof SyntaxError),
      };
    }
  }

  return {
    async getJson(
      path: string,
      query: Record<string, string | number | boolean | undefined> = {},
    ): Promise<HttpResult> {
      if (!path.startsWith("/api/") || path.includes("..") || path.includes("//")) {
        return { ok: false, code: "invalid_request" };
      }
      const url = new URL(path, CLANKER_ORIGIN);
      for (const [k, v] of Object.entries(query))
        if (v !== undefined) url.searchParams.set(k, String(v));
      if (url.origin !== CLANKER_ORIGIN) return { ok: false, code: "invalid_request" };

      if (o.now() < openUntil) return { ok: false, code: "upstream_unavailable" };

      const deadlineAt = o.now() + o.deadlineMs;
      let last: HttpResult = { ok: false, code: "upstream_unavailable" };
      for (let n = 1; n <= o.maxAttempts; n++) {
        const remaining = deadlineAt - o.now();
        const result = await attempt(url.toString(), Math.max(1, Math.min(o.timeoutMs, remaining)));
        if (result.ok) {
          consecutiveFailures = 0;
          return result;
        }
        last = { ok: false, code: result.code, retryAfterSeconds: result.retryAfterSeconds };
        if (!result.retry || n === o.maxAttempts) break;
        const backoff = Math.min(o.maxDelayMs, o.baseDelayMs * 2 ** (n - 1));
        const wait = result.waitMs ?? Math.floor(o.random() * backoff); // full jitter
        if (wait >= deadlineAt - o.now()) break; // waiting would use up the deadline (also true once it has passed)
        await o.sleep(wait);
      }
      // 400/404 are our/their answer about this request, not signs of an unhealthy upstream.
      if (last.code !== "not_found" && last.code !== "invalid_request") recordFailure();
      return last;
    },
  };
}

export type ClankerHttp = ReturnType<typeof createClankerHttp>;
