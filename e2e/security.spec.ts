import { expect, test, type APIResponse } from "@playwright/test";

const nonceFromCsp = (csp: string | undefined) => /'nonce-([^']+)'/.exec(csp ?? "")?.[1];

/** Pages that must all be protected: the home page, the CSWAP page, a 404, and paths that merely start with "api". */
const PAGES = ["/", "/token", "/does-not-exist", "/api-status", "/apidocs"];

async function scriptTags(res: APIResponse) {
  const html = await res.text();
  return { html, tags: html.match(/<script\b[^>]*>/gi) ?? [] };
}

// Each request here is its own client, so the per-route rate limits (6 a minute for simulate) never interfere.
let ipCounter = 100;

test.describe("page security headers and nonces", () => {
  for (const path of PAGES) {
    test(`${path}: CSP present and every script carries this response's nonce`, async ({
      request,
    }) => {
      const res = await request.get(path);
      const csp = res.headers()["content-security-policy"];
      expect(csp, "missing Content-Security-Policy").toBeTruthy();
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("unsafe-eval");

      const nonce = nonceFromCsp(csp);
      expect(nonce).toBeTruthy();

      const { tags } = await scriptTags(res);
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(tag, "script without the response nonce").toContain(`nonce="${nonce}"`);
      }
    });
  }

  test("pages are rendered per request: nonces and HTML differ between requests", async ({
    request,
  }) => {
    const [a, b] = [await request.get("/"), await request.get("/")];
    const [na, nb] = [
      nonceFromCsp(a.headers()["content-security-policy"]),
      nonceFromCsp(b.headers()["content-security-policy"]),
    ];
    expect(na).not.toBe(nb);
    expect(await a.text()).not.toBe(await b.text());
  });

  test("requests that claim to be prefetches are still protected", async ({ request }) => {
    const variants: Record<string, string>[] = [
      { purpose: "prefetch" },
      { "next-router-prefetch": "1" },
      { "sec-purpose": "prefetch" },
    ];
    for (const headers of variants) {
      const res = await request.get("/", { headers });
      expect(res.headers()["content-security-policy"], JSON.stringify(headers)).toBeTruthy();
    }
  });

  test("baseline hardening headers are present and the framework is not advertised", async ({
    request,
  }) => {
    const h = (await request.get("/")).headers();
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["strict-transport-security"]).toContain("max-age=");
    expect(h["permissions-policy"]).toContain("camera=()");
    expect(h["cross-origin-opener-policy"]).toBe("same-origin");
    expect(h["x-powered-by"]).toBeUndefined();
  });
});

test.describe("API security", () => {
  test("responses are locked down, uncached, and carry rate-limit headers", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    const h = res.headers();
    expect(h["content-security-policy"]).toContain("default-src 'none'");
    expect(h["cache-control"]).toBe("no-store");
    expect(h["ratelimit-limit"]).toBe("60");
  });

  test("state-changing methods are refused", async ({ request }) => {
    for (const method of ["post", "put", "patch", "delete"] as const) {
      const res = await request[method]("/api/health");
      expect(res.status(), method).toBe(405);
    }
  });
});

test.describe("data routes (no upstream call is needed for any of these)", () => {
  const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01";

  test("invalid input is refused with a generic 400 and the locked-down API headers", async ({
    request,
  }) => {
    for (const path of [
      "/api/tokens?limit=99",
      "/api/tokens?q=a",
      "/api/tokens?sortBy=bad",
      "/api/tokens?unknown=1",
      "/api/tokens/trending?page=2",
      `/api/tokens/not-an-address/market`,
      `/api/tokens/${ADDR}/market?chainId=1`,
      `/api/tokens/not-an-address/trade-support`,
      `/api/tokens/${ADDR}/trade-support?poolId=0x1`,
      `/api/tokens/not-an-address/quote?amountIn=10000000000000000`,
      `/api/tokens/${ADDR}/quote`,
      `/api/tokens/${ADDR}/quote?amountIn=0`,
      `/api/tokens/${ADDR}/quote?amountIn=1e16`,
      `/api/tokens/${ADDR}/quote?amountIn=10000000000000000&slippageBps=9`,
      `/api/tokens/${ADDR}/quote?amountIn=10000000000000000&slippageBps=1001`,
      `/api/tokens/${ADDR}/quote?amountIn=10000000000000000&router=0x1`,
      `/api/tokens/${ADDR}/quote?amountIn=10000000000000000&amountIn=2`,
      `/api/tokens/not-an-address/simulate?amountIn=10000000000000000&sender=0x00000000000000000000000000000000deadbeef`,
      `/api/tokens/${ADDR}/simulate?amountIn=10000000000000000`,
      `/api/tokens/${ADDR}/simulate?amountIn=10000000000000000&sender=0x1234`,
      `/api/tokens/${ADDR}/simulate?amountIn=10000000000000000&sender=0x${"0".repeat(40)}`,
      `/api/tokens/${ADDR}/simulate?amountIn=10000000000000000&sender=${ADDR}`,
      `/api/tokens/${ADDR}/simulate?amountIn=10000000000000000&sender=0x00000000000000000000000000000000deadbeef&to=0x1`,
      `/api/tokens/${ADDR}/simulate?amountIn=10000000000000000&sender=0x00000000000000000000000000000000deadbeef&recipient=0x1`,
      `/api/tokens/${ADDR}/simulate?amountIn=0&sender=0x00000000000000000000000000000000deadbeef`,
      `/api/tokens/${ADDR}/sell-preview?amountIn=10000000000000000`,
      `/api/tokens/${ADDR}/sell-preview?amountIn=10000000000000000&sender=${ADDR}`,
      `/api/tokens/${ADDR}/sell-preview?amountIn=10000000000000000&sender=0x00000000000000000000000000000000deadbeef&slippageBps=301`,
      `/api/tokens/${ADDR}/sell-preview?amountIn=10000000000000000&sender=0x00000000000000000000000000000000deadbeef&permit=0x`,
    ]) {
      const res = await request.get(path, {
        headers: { "x-real-ip": `198.51.100.${++ipCounter}` },
      });
      expect(res.status(), path).toBe(400);
      expect(await res.json(), path).toEqual({ error: "invalid_request" });
      const h = res.headers();
      expect(h["content-security-policy"], path).toContain("default-src 'none'");
      expect(h["cache-control"], path).toBe("no-store");
      expect(h["x-content-type-options"], path).toBe("nosniff");
    }
  });

  test("the routes render per request (a prerendered route would ignore the query string)", async ({
    request,
  }) => {
    const res = await request.get("/api/tokens/trending?page=2");
    expect(res.status()).toBe(400);
  });

  test("state-changing methods are refused on every data route", async ({ request }) => {
    for (const path of [
      "/api/tokens",
      "/api/tokens/trending",
      `/api/tokens/${ADDR}/market`,
      `/api/tokens/${ADDR}/trade-support`,
      `/api/tokens/${ADDR}/quote?amountIn=10000000000000000`,
      `/api/tokens/${ADDR}/simulate?amountIn=10000000000000000&sender=0x00000000000000000000000000000000deadbeef`,
      `/api/tokens/${ADDR}/sell-preview?amountIn=10000000000000000&sender=0x00000000000000000000000000000000deadbeef`,
    ]) {
      for (const method of ["post", "put", "patch", "delete"] as const) {
        expect((await request[method](path)).status(), `${method} ${path}`).toBe(405);
      }
    }
  });
});

test("trade-support never reports a verdict from recorded fixture data", async ({ request }) => {
  // E2E runs in fixture mode: the chain must not be consulted, and nothing may be "supported".
  const addr = "0xabcdef0123456789abcdef0123456789abcdef01";
  const res = await request.get(`/api/tokens/${addr}/trade-support`);
  expect(res.status()).toBe(503);
  expect(await res.json()).toMatchObject({ error: "unverifiable", reason: "fixture_mode" });
});

test("quote never returns a number from recorded fixture data", async ({ request }) => {
  // E2E runs in fixture mode: no chain read, so there is nothing to quote, and nothing is cached.
  const addr = "0xabcdef0123456789abcdef0123456789abcdef01";
  const res = await request.get(`/api/tokens/${addr}/quote?amountIn=10000000000000000`);
  expect(res.status()).toBe(503);
  expect(await res.json()).toMatchObject({ error: "unverifiable", reason: "fixture_mode" });
  expect(res.headers()["cache-control"]).toBe("no-store");
});

test("simulate never returns calldata from recorded fixture data", async ({ request }) => {
  const addr = "0xabcdef0123456789abcdef0123456789abcdef01";
  const res = await request.get(
    `/api/tokens/${addr}/simulate?amountIn=10000000000000000&sender=0x00000000000000000000000000000000deadbeef`,
    { headers: { "x-real-ip": "198.51.100.99" } },
  );
  expect(res.status()).toBe(503);
  expect(await res.json()).toEqual({
    error: "unverifiable",
    reason: "fixture_mode",
    retryAfter: 5,
  });
  expect(res.headers()["cache-control"]).toBe("no-store");
});

test("sell-preview never returns a figure from recorded fixture data", async ({ request }) => {
  const addr = "0xabcdef0123456789abcdef0123456789abcdef01";
  const res = await request.get(
    `/api/tokens/${addr}/sell-preview?amountIn=10000000000000000&sender=0x00000000000000000000000000000000deadbeef`,
    { headers: { "x-real-ip": "198.51.100.98" } },
  );
  expect(res.status()).toBe(503);
  expect(await res.json()).toEqual({
    error: "unverifiable",
    reason: "fixture_mode",
    retryAfter: 5,
  });
  expect(res.headers()["cache-control"]).toBe("no-store");
});

test.describe("in a real browser", () => {
  test("the page loads and hydrates with zero CSP violations", async ({ page }) => {
    const problems: string[] = [];
    page.on("console", (m) => {
      if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));

    await page.goto("/", { waitUntil: "networkidle" });
    expect(problems).toEqual([]);
    // Next.js defines window.next once its client runtime has started: proves scripts ran.
    expect(await page.evaluate(() => typeof (window as { next?: unknown }).next)).toBe("object");
  });

  test("injected markup cannot execute script (parser-inserted, event handler, javascript: link)", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.evaluate(() => {
      const d = document.createElement("div");
      d.innerHTML = '<img src="data:," onerror="window.__x=\'onerror\'">';
      document.body.appendChild(d);
      const a = document.createElement("a");
      a.href = "javascript:window.__x='javascript-url'";
      document.body.appendChild(a);
      a.click();
    });
    // document.write replaces the whole document, so it goes last.
    await page.evaluate(() => {
      document.write('<script>window.__x = "document.write"<\/script>');
    });
    await page.waitForTimeout(500);
    const executed = await page.evaluate(() => (window as unknown as { __x?: string }).__x ?? null);
    expect(executed).toBeNull();
  });

  test("styling policy: inline style attributes are blocked, class-based styling and CSSOM work", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    const result = await page.evaluate(() => {
      const probe = (apply: (el: HTMLElement) => void) => {
        const el = document.createElement("div");
        document.body.appendChild(el);
        apply(el);
        return getComputedStyle(el).width;
      };
      return {
        // What a React `style={{ width: 123 }}` prop renders into: blocked by our CSP.
        styleAttribute: probe((el) => el.setAttribute("style", "display:block;width:123px")),
        // Setting properties through the CSSOM (what canvas/chart libraries do) is allowed.
        cssom: probe((el) => {
          el.style.display = "block";
          el.style.width = "123px";
        }),
      };
    });
    expect(result.styleAttribute).not.toBe("123px");
    expect(result.cssom).toBe("123px");
  });
});
