import { describe, expect, it, vi } from "vitest";
import { CLANKER_ORIGIN, createClankerHttp } from "./http";

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...(init.headers as object) },
    ...init,
  });
const status = (code: number, headers: Record<string, string> = {}) =>
  new Response("x", { status: code, headers });

function setup(
  responses: Array<Response | Error>,
  extra: Parameters<typeof createClankerHttp>[0] = {},
) {
  const queue = [...responses];
  const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) => {
    void _input;
    void _init;
    const next = queue.shift();
    if (!next) throw new Error("unexpected extra request");
    if (next instanceof Error) throw next;
    return next;
  });
  const sleeps: number[] = [];
  let t = 1_000_000;
  const http = createClankerHttp({
    fetch: fetchMock as unknown as typeof fetch,
    sleep: async (ms) => void sleeps.push(ms),
    random: () => 0.5,
    now: () => t,
    ...extra,
  });
  return { http, fetchMock, sleeps, advance: (ms: number) => (t += ms) };
}

describe("request construction", () => {
  it("calls only the fixed origin, GET, no redirects, no cache, generic user agent", async () => {
    const { http, fetchMock } = setup([json({ a: 1 })]);
    await http.getJson("/api/tokens", { chainId: 8453, limit: 5, q: undefined });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(`${CLANKER_ORIGIN}/api/tokens?chainId=8453&limit=5`);
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("manual");
    expect(init?.cache).toBe("no-store");
    const ua = (init?.headers as Record<string, string>)["user-agent"];
    expect(ua).toBe("Bodycount/0.1");
  });
  it("refuses a redirect answer instead of following it", async () => {
    const { http, fetchMock } = setup([
      new Response(null, { status: 302, headers: { location: "https://evil.example/" } }),
    ]);
    expect(await http.getJson("/api/tokens")).toEqual({ ok: false, code: "upstream_unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each([
    "https://evil.example/api/x",
    "//evil.example/api/x",
    "/other",
    "/api/../x",
    "/api//x",
    "api/x",
  ])("refuses path %s without making a request", async (path) => {
    const { http, fetchMock } = setup([]);
    expect(await http.getJson(path)).toEqual({ ok: false, code: "invalid_request" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("encodes query values so they cannot add parameters or change the host", async () => {
    const { http, fetchMock } = setup([json({})]);
    await http.getJson("/api/tokens", { q: "a&chainId=1#x" });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin).toBe(CLANKER_ORIGIN);
    expect(url.searchParams.get("q")).toBe("a&chainId=1#x");
    expect(url.searchParams.has("chainId")).toBe(false);
  });
});

describe("responses", () => {
  it("returns parsed JSON", async () => {
    const { http } = setup([json({ ok: [1] })]);
    expect(await http.getJson("/api/x")).toEqual({ ok: true, json: { ok: [1] } });
  });
  it.each([
    ["404", status(404), "not_found"],
    ["400", status(400), "invalid_request"],
    ["500", status(500), "upstream_unavailable"],
    ["302", status(302), "upstream_unavailable"],
    [
      "html",
      new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
      "invalid_upstream",
    ],
    [
      "bad json",
      new Response("{nope", { status: 200, headers: { "content-type": "application/json" } }),
      "invalid_upstream",
    ],
  ])("maps %s", async (_n, res, code) => {
    const { http, fetchMock } = setup([res]);
    expect(await http.getJson("/api/x")).toMatchObject({ ok: false, code });
    expect(fetchMock).toHaveBeenCalledTimes(1); // none of these is retried
  });
  it("rejects a body over the size cap by Content-Length", async () => {
    const { http } = setup([json({}, { headers: { "content-length": "5000" } })], {
      maxBytes: 100,
    });
    expect(await http.getJson("/api/x")).toMatchObject({ ok: false, code: "invalid_upstream" });
  });
  it("rejects a streamed body over the cap without a Content-Length", async () => {
    const big = new Response(JSON.stringify({ pad: "x".repeat(500) }), {
      headers: { "content-type": "application/json" },
    });
    const { http } = setup([big], { maxBytes: 100 });
    expect(await http.getJson("/api/x")).toMatchObject({ ok: false, code: "invalid_upstream" });
  });
});

describe("retry and backoff", () => {
  it("retries a 503 and then succeeds, with jittered exponential delays", async () => {
    const { http, fetchMock, sleeps } = setup([status(503), status(502), json({ ok: 1 })]);
    expect(await http.getJson("/api/x")).toEqual({ ok: true, json: { ok: 1 } });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([125, 250]); // random 0.5 * (250, 500)
  });
  it("retries network errors, then gives up after maxAttempts", async () => {
    const { http, fetchMock } = setup([new Error("x"), new Error("y"), new Error("z")]);
    expect(await http.getJson("/api/x")).toEqual({ ok: false, code: "upstream_unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it("never sleeps longer than maxDelayMs", async () => {
    const { http, sleeps } = setup([status(503), status(503), status(503), status(503), json({})], {
      maxAttempts: 5,
      random: () => 0.999,
      maxDelayMs: 600,
    });
    await http.getJson("/api/x");
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(600);
  });
  it("honours a short Retry-After on 429", async () => {
    const { http, sleeps } = setup([status(429, { "retry-after": "2" }), json({})]);
    expect((await http.getJson("/api/x")).ok).toBe(true);
    expect(sleeps).toEqual([2000]);
  });
  it("does not wait for a long Retry-After: reports rate_limited with the delay", async () => {
    const { http, fetchMock, sleeps } = setup([status(429, { "retry-after": "60" })]);
    expect(await http.getJson("/api/x")).toEqual({
      ok: false,
      code: "rate_limited",
      retryAfterSeconds: 60,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });
  it("ignores a malformed Retry-After and falls back to backoff", async () => {
    const { http, sleeps } = setup([
      status(429, { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }),
      json({}),
    ]);
    expect((await http.getJson("/api/x")).ok).toBe(true);
    expect(sleeps).toEqual([125]);
  });
});

describe("circuit breaker", () => {
  const failing = () => Array.from({ length: 30 }, () => status(500));
  it("opens after repeated failures, fails fast, then closes after the cooldown", async () => {
    const { http, fetchMock, advance } = setup([...failing().slice(0, 3), json({ back: true })], {
      breakerThreshold: 3,
      breakerCooldownMs: 10_000,
    });
    for (let i = 0; i < 3; i++) await http.getJson("/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await http.getJson("/api/x")).toEqual({ ok: false, code: "upstream_unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(3); // no request while open
    advance(10_001);
    expect(await http.getJson("/api/x")).toEqual({ ok: true, json: { back: true } });
  });
  it("is not tripped by 404 or 400 answers", async () => {
    const { http, fetchMock } = setup(
      Array.from({ length: 10 }, () => status(404)),
      { breakerThreshold: 2 },
    );
    for (let i = 0; i < 10; i++) await http.getJson("/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });
  it("a success resets the failure count", async () => {
    const { http, fetchMock } = setup(
      [status(500), status(500), json({}), status(500), status(500), json({})],
      {
        breakerThreshold: 3,
      },
    );
    for (let i = 0; i < 6; i++) await http.getJson("/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});

describe("regression M4: overall deadline", () => {
  /** Slow upstream on a controllable clock: each attempt takes `attemptMs`, sleeps advance time. */
  function slowSetup(attemptMs: number, extra: Parameters<typeof createClankerHttp>[0] = {}) {
    let t = 0;
    const timeouts: number[] = [];
    const fetchMock = vi.fn(async (_input: unknown, init?: RequestInit) => {
      void _input;
      void init;
      t += attemptMs;
      return status(503);
    });
    const http = createClankerHttp({
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async (ms) => void (t += ms),
      random: () => 1,
      now: () => t,
      ...extra,
    });
    return { http, fetchMock, elapsed: () => t, timeouts };
  }

  it("has a default deadline well under the old 16 s worst case", async () => {
    const { DEFAULT_HTTP_OPTIONS } = await import("./http");
    expect(DEFAULT_HTTP_OPTIONS.deadlineMs).toBeLessThanOrEqual(10_000);
    const worst = DEFAULT_HTTP_OPTIONS.deadlineMs; // the loop never starts an attempt or a wait past this
    expect(worst).toBeLessThan(16_000);
  });
  it("stops retrying once the deadline has passed and reports the failure", async () => {
    const { http, fetchMock, elapsed } = slowSetup(4_000, { deadlineMs: 8_000, maxAttempts: 10 });
    const r = await http.getJson("/api/x");
    expect(r).toMatchObject({ ok: false, code: "upstream_unavailable" });
    expect(fetchMock.mock.calls.length).toBeLessThan(10);
    // never begins an attempt after the deadline: at most one attempt's length past it
    expect(elapsed()).toBeLessThanOrEqual(8_000 + 4_000);
  });
  it("does not sleep for a backoff or Retry-After that would use up the deadline", async () => {
    const queue = [status(429, { "retry-after": "3" }), json({ never: "reached" })];
    let t = 0;
    const sleeps: number[] = [];
    const http = createClankerHttp({
      fetch: (async () => queue.shift()!) as unknown as typeof fetch,
      sleep: async (ms) => void (sleeps.push(ms), (t += ms)),
      now: () => t,
      deadlineMs: 2_000,
    });
    const r = await http.getJson("/api/x");
    expect(r).toMatchObject({ ok: false, code: "rate_limited" });
    expect(sleeps).toEqual([]); // a 3 s wait cannot fit in a 2 s deadline
  });
  it("still retries and succeeds when time allows", async () => {
    const { http } = setup([status(503), json({ ok: 1 })]);
    expect(await http.getJson("/api/x")).toEqual({ ok: true, json: { ok: 1 } });
  });
  it("caps each attempt's timeout by the time remaining", async () => {
    const signals: AbortSignal[] = [];
    let t = 0;
    const spy = vi.spyOn(AbortSignal, "timeout");
    const http = createClankerHttp({
      fetch: (async (_u: unknown, init?: RequestInit) => {
        signals.push(init!.signal!);
        t += 3_000;
        return status(503);
      }) as unknown as typeof fetch,
      sleep: async (ms) => void (t += ms),
      random: () => 0,
      now: () => t,
      deadlineMs: 5_000,
      timeoutMs: 4_000,
      maxAttempts: 5,
    });
    await http.getJson("/api/x");
    const used = spy.mock.calls.map((c) => c[0]);
    expect(used[0]).toBe(4_000);
    expect(used[1]).toBe(2_000); // only 2 s of the 5 s deadline were left
    spy.mockRestore();
  });
});
