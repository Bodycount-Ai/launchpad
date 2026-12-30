import { expect, test } from "@playwright/test";

/**
 * Page behaviour against RECORDED Clanker responses, never the live API. The e2e server runs with
 * BODYCOUNT_E2E_FIXTURES=1 (see playwright.config.ts), which feeds the recorded fixtures through
 * the real HTTP client, validation and mapping. These tests therefore see the same data on every
 * run. The live API is covered separately by the opt-in smoke test (CLANKER_LIVE=1).
 */

/**
 * The page limiter (60 per minute per client) would be exhausted by one shared client key once the
 * token page has this many tests. Each token-page test gets its own key (a documentation-range
 * address), so none depends on how many pages the others loaded. The limit itself is tested in
 * the last describe block with its own keys.
 */
let clientCounter = 0;
test.beforeEach(async ({ context }, info) => {
  if (!info.titlePath.some((t) => t.startsWith("token page"))) return;
  clientCounter += 1;
  await context.setExtraHTTPHeaders({ "x-real-ip": `203.0.113.${(clientCounter % 250) + 1}` });
});

// Fixture tokens (src/server/providers/clanker/__fixtures__/list.json).
const TAX_TOKEN = "0xA11e8702FFA9067B2655eBAA695593Ee9ff0cccc"; // BLUE, clanker_tax: buy 3%, sell 4%
const TRADING_TOKEN = "0xa4CCdeaeB02e574aaF89EB39bCa73169327dcCcc"; // TE, clanker_tax with recorded trading figures
const NO_HOLDERS_TOKEN = "0x5CA483d5142fBd287C0509dD57f9E835902AE63A"; // NBR: listed, but no recorded holders
const UNKNOWN_TOKEN = "0x1111111111111111111111111111111111111111"; // well-formed, not in the fixtures

test.describe("test mode", () => {
  test("every page says it is showing recorded fixture data", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("status").filter({ hasText: "recorded fixture data" }),
    ).toBeVisible();
  });
});

test.describe("test mode (API)", () => {
  test("API responses are marked as fixture data", async ({ request }) => {
    for (const path of ["/api/tokens?limit=1", "/api/tokens?limit=99"]) {
      const res = await request.get(path);
      expect(res.headers()["x-fixture-data"], path).toBe("1");
    }
  });
});

test.describe("discover page on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("every row shows price, 24h change, tax and warnings without sideways scrolling", async ({
    page,
  }) => {
    await page.goto("/?sortBy=deployed-at");
    const list = page.getByRole("list", { name: "Clanker tokens on Base" });
    await expect(list).toBeVisible();
    await expect(page.locator("table")).toBeHidden();
    const rows = list.locator(":scope > li");
    await expect(rows).toHaveCount(7);
    const blue = rows.filter({ hasText: "BLUE" });
    await expect(blue).toContainText("$0.00000401");
    await expect(blue).toContainText("0.00%");
    await expect(blue).toContainText("Buy 3% · Sell 4%");
    await expect(blue).toContainText("No warning tags returned");
    await expect(blue).toContainText(/\$[\d.,]+\s*· old/);
    await expect(blue).toContainText(/Age (\d+[mhd]|<1m|Unavailable)/);
    await expect(rows.filter({ hasText: "NBR" })).toContainText("UNUSUAL_POSITIONS");
    for (const row of await rows.all()) {
      await expect(row).toContainText(/Buy \d+(\.\d+)?% · Sell|Tax not reported/);
      const box = await row.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    }
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByText(/not the total cost/)).toHaveCount(1);
  });
});

test.describe("token page", () => {
  test("a malformed address is a genuine HTTP 404 with the not-found page", async ({ request }) => {
    for (const path of [
      "/token/not-an-address",
      "/token/0x123",
      `/token/${TAX_TOKEN}0`,
      "/token/..%2F..%2Fapi%2Fhealth",
      "/token/%3Cscript%3E",
      "/token/%E0%A4%A",
    ]) {
      const res = await request.get(path);
      expect(res.status(), path).toBe(404);
      const body = await res.text();
      expect(body, path).toContain("Not found");
      expect(body, path).toContain('name="robots" content="noindex"');
      // The 404 is still covered by the nonce CSP, and every script carries that nonce.
      const csp = res.headers()["content-security-policy"] ?? "";
      const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
      expect(nonce, path).toBeTruthy();
      const scripts = body.match(/<script\b[^>]*>/g) ?? [];
      expect(scripts.length, path).toBeGreaterThan(0);
      for (const tag of scripts) expect(tag, path).toContain(`nonce="${nonce}"`);
    }
  });

  test("a well-formed address reaches the page", async ({ request }) => {
    const res = await request.get(`/token/${TAX_TOKEN}`);
    expect(res.status()).toBe(200);
  });

  test("shows the token's tax rates, tax note, warning state and market stats", async ({
    page,
  }) => {
    await page.goto(`/token/${TAX_TOKEN}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Happy Christmas");
    await expect(page.getByText("Buy 3% · Sell 4%")).toBeVisible();
    await expect(page.getByText(/not the total cost of a trade|not the total cost/)).toBeVisible();
    await expect(page.getByText("No warning tags returned").first()).toBeVisible();
    // The price is in the token header (the chart beside it may show the same latest close).
    const tokenHeader = page
      .locator("header")
      .filter({ has: page.getByRole("heading", { level: 1 }) });
    await expect(tokenHeader.getByText("$0.00000401")).toBeVisible();
    // The source gives no holder count for this token: shown as unavailable, never as a number.
    await expect(page.locator("dt", { hasText: "Holders" }).locator("..")).toContainText(
      "Unavailable",
    );
  });

  test("market analysis shows price windows, activity and the three calculated ratios", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}`);
    const panel = page.getByRole("heading", { name: "Market analysis" }).locator("..");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("+3.05%"); // 12h
    await expect(panel).toContainText("-6.41%"); // 24h
    await expect(panel.getByText("Unique buyers").locator("..")).toContainText("4");
    await expect(panel).toContainText("41.7%"); // liquidity / market cap
    await expect(panel).toContainText("0.04×"); // 24h volume / liquidity
    await expect(panel).toContainText("45.5%"); // buy share
    await expect(panel.getByText("buys ÷ (buys + sells) × 100")).toBeVisible();
    await expect(panel.getByRole("img")).toHaveAccessibleName(/Buys are 45\.5%/);
    await expect(panel.getByText(/not data from the source/)).toBeVisible();
    // Tax and warnings remain on the page with the analysis.
    await expect(page.getByText(/Buy \d+% · Sell \d+%/)).toBeVisible();
  });
  test("a token with no trades shows real zeros and an unavailable buy share, never a made-up one", async ({
    page,
  }) => {
    await page.goto(`/token/${TAX_TOKEN}`);
    const panel = page.getByRole("heading", { name: "Market analysis" }).locator("..");
    await expect(panel.getByText("Buys", { exact: true }).locator("..")).toContainText("0");
    await expect(panel.getByText("Buy share of trades").locator("..")).toContainText("Unavailable");
    await expect(panel.getByRole("img")).toHaveCount(0);
    await expect(panel).not.toContainText(/NaN|Infinity/);
  });
  test("tab navigation links Overview and Holders; unbuilt tabs and unknown parameters are refused", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}`);
    const nav = page.getByRole("navigation", { name: "Token sections" });
    await expect(nav.getByRole("link", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(nav.getByRole("link", { name: "Holders" })).toHaveAttribute(
      "href",
      `/token/${TRADING_TOKEN.toLowerCase()}?tab=holders`,
    );
    await page.goto(`/token/${TRADING_TOKEN}?tab=overview`);
    await expect(page.getByRole("heading", { name: "Market analysis" })).toBeVisible();
    for (const qs of [
      "?tab=orders",
      "?foo=bar",
      "?tab=holders&tab=holders",
      "?tab=trades&cursor=bad%20cursor",
      "?tab=holders&cursor=abc",
      "?cursor=abc",
    ]) {
      await page.goto(`/token/${TRADING_TOKEN}${qs}`);
      await expect(page.getByRole("alert").filter({ hasText: "not valid" }), qs).toBeVisible();
    }
  });
  test("holders tab: count, the source's top-10 figure, calculated figures, labelled wallets and explorer links", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=holders`);
    await expect(page.getByRole("heading", { name: "Holders", exact: true })).toBeVisible();
    await expect(page.getByText("Top 10 share (source figure)").locator("..")).toContainText(
      "38.06%",
    );
    await expect(page.getByText("Largest 10 listed wallets").locator("..")).toContainText("58.59%");
    await expect(page.getByText("Largest 10 without a label").locator("..")).toContainText(
      "38.06%",
    );
    await expect(page.getByRole("row")).toHaveCount(51);
    await expect(page.getByText("Pool", { exact: true })).toBeVisible();
    await expect(page.getByRole("table").getByText("Creator", { exact: true })).toBeVisible();
    const link = page.locator("tbody a").first();
    await expect(link).toHaveAttribute(
      "href",
      /^https:\/\/basescan\.org\/address\/0x[0-9a-f]{40}$/,
    );
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    // Tax and warnings stay on the page; the market analysis is Overview-only.
    await expect(page.getByText(/Buy \d+% · Sell \d+%/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Market analysis" })).toHaveCount(0);
    await expect(page.getByText(/not a verdict or advice/)).toBeVisible();
  });
  test("holders tab: a token whose source keeps no holder list says so, not 'zero holders'", async ({
    page,
  }) => {
    await page.goto(`/token/${TAX_TOKEN}?tab=holders`);
    await expect(page.getByText(/keeps no holder list for this token/)).toBeVisible();
    await expect(page.getByText(/does not mean the token has no holders/)).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
  });
  test("holders tab: a listed token the holders endpoint does not know shows a clear message", async ({
    page,
  }) => {
    await page.goto(`/token/${NO_HOLDERS_TOKEN}?tab=holders`);
    await expect(page.getByText(/no holder information for this token/)).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
  });
  test("holders tab: an unknown token is not-found and never asks for holders", async ({
    page,
  }) => {
    await page.goto(`/token/${UNKNOWN_TOKEN}?tab=holders`);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
  });
  test("trades tab: buys and sells with times, amounts, prices and BaseScan transaction links", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=trades`);
    await expect(page.getByRole("heading", { name: "Recent trades" })).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(9); // header + 8 recorded trades
    await expect(page.getByRole("cell", { name: "Buy", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("cell", { name: "Sell", exact: true }).first()).toBeVisible();
    const tx = page.locator("tbody a", { hasText: "View" }).first();
    await expect(tx).toHaveAttribute("href", /^https:\/\/basescan\.org\/tx\/0x[0-9a-f]{64}$/);
    await expect(tx).toHaveAttribute("rel", "noopener noreferrer");
    await expect(page.locator("tbody time").first()).toHaveAttribute(
      "datetime",
      /^\d{4}-\d\d-\d\dT/,
    );
    await expect(page.getByText(/Buy \d+% · Sell \d+%/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Market analysis" })).toHaveCount(0);
    await expect(page.getByText(/not a complete history/)).toBeVisible();
  });
  test("trades tab: older trades paginate by the cursor and link back to the newest", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=trades`);
    const first = await page.locator("tbody time").first().getAttribute("datetime");
    await page.getByRole("link", { name: "Older trades" }).click();
    await expect(page).toHaveURL(/\?tab=trades&cursor=/);
    await expect(page.getByRole("row")).toHaveCount(9);
    expect(await page.locator("tbody time").first().getAttribute("datetime")).not.toBe(first);
    await expect(page.getByRole("link", { name: "Older trades" })).toHaveCount(0);
    await page.getByRole("link", { name: "Back to the newest trades" }).click();
    await expect(page).toHaveURL(/\?tab=trades$/);
  });
  test("trades tab: a made-up cursor is refused calmly without reaching the source", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=trades&cursor=bWFkZS11cA`);
    await expect(page.getByText(/no longer available/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to the newest trades" })).toBeVisible();
  });
  test("trades tab: a token with no trades says so", async ({ page }) => {
    await page.goto(`/token/${TAX_TOKEN}?tab=trades`);
    await expect(page.getByText(/returned no trades for this token/)).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
  });
  test("trades tab: a listed token the trades endpoint does not know shows a clear message", async ({
    page,
  }) => {
    await page.goto(`/token/${NO_HOLDERS_TOKEN}?tab=trades`);
    await expect(page.getByText(/no trade information for this token/)).toBeVisible();
  });
  test("trades tab: an unknown token is not-found", async ({ page }) => {
    await page.goto(`/token/${UNKNOWN_TOKEN}?tab=trades`);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
  });
  test("chart tab: candlesticks and volume from the recorded candles, with timeframe links", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=chart`);
    await expect(page.getByRole("heading", { name: "Price chart" })).toBeVisible();
    const chart = page.getByRole("img", { name: /Candlestick chart of 30 candles with volume/ });
    await expect(chart).toBeVisible();
    await expect(chart.locator("[data-candle]")).toHaveCount(30);
    await expect(page.getByText(/does not document the unit/)).toBeVisible();
    await expect(page.getByText(/Buy \d+% · Sell \d+%/)).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Chart timeframe" });
    await expect(nav.getByRole("link")).toHaveCount(6);
    await expect(nav.getByRole("link", { name: "1h" })).toHaveAttribute("aria-current", "true");
  });
  test("chart tab: selecting a recorded timeframe (1D) reloads the chart", async ({ page }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=chart`);
    await page
      .getByRole("navigation", { name: "Chart timeframe" })
      .getByRole("link", { name: "1D" })
      .click();
    await expect(page).toHaveURL(/\?tab=chart&tf=1D$/);
    await expect(
      page.getByRole("navigation", { name: "Chart timeframe" }).getByRole("link", { name: "1D" }),
    ).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("img", { name: /Candlestick chart/ })).toBeVisible();
  });
  test("chart tab: a timeframe with no recorded data says so and keeps the timeframe links", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=chart&tf=5`);
    await expect(page.getByText(/no candle data for this token at this timeframe/)).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Chart timeframe" })).toBeVisible();
  });
  test("chart tab: a single zero-volume candle (BLUE) renders without breaking", async ({
    page,
  }) => {
    await page.goto(`/token/${TAX_TOKEN}?tab=chart`);
    await expect(page.getByRole("img", { name: /Candlestick chart of 1 candles/ })).toBeVisible();
  });
  test("chart tab: a listed token without recorded candles shows a clear message", async ({
    page,
  }) => {
    await page.goto(`/token/${NO_HOLDERS_TOKEN}?tab=chart`);
    await expect(page.getByText(/no candle data for this token/)).toBeVisible();
  });
  test("chart tab: invalid timeframes are rejected and an unknown token is not-found", async ({
    page,
  }) => {
    for (const qs of ["&tf=1d", "&tf=7", "&tf=60%20", "&tf=60&tf=5", "&tf=60&cursor=abc"]) {
      await page.goto(`/token/${TRADING_TOKEN}?tab=chart${qs}`);
      await expect(page.getByRole("alert").filter({ hasText: "not valid" }), qs).toBeVisible();
    }
    await page.goto(`/token/${TRADING_TOKEN}?tab=holders&tf=60`);
    await expect(page.getByRole("alert").filter({ hasText: "not valid" })).toBeVisible();
    await page.goto(`/token/${UNKNOWN_TOKEN}?tab=chart`);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
  });
  test("tax and warning facts: tax rates, what they include, and the tax note", async ({
    page,
  }) => {
    await page.goto(`/token/${TAX_TOKEN}`);
    await expect(page.getByText("Buy 3% · Sell 4%")).toBeVisible();
    await expect(page.getByText(/read from the data source/)).toBeVisible();
    await expect(page.getByText(/Clanker documents 1% to 10%/)).toBeVisible();
    await expect(page.getByText(/including Clanker's own fee/)).toBeVisible();
    await expect(page.getByText("No warning tags returned")).toBeVisible();
    await expect(page.getByText(/adds no score/)).toBeVisible();
    const link = page.getByRole("link", { name: /warning tag documentation/ });
    await expect(link).toHaveAttribute(
      "href",
      "https://docs.clanker.world/general/clanker.world-warning-tags",
    );
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
  test("tax and warning facts: a documented tag gets its meaning and an older token says tax is not reported", async ({
    page,
  }) => {
    await page.goto(`/token/${NO_HOLDERS_TOKEN}`); // NBR: clanker_v4 with UNUSUAL_POSITIONS
    await expect(page.getByText("UNUSUAL_POSITIONS", { exact: true })).toBeVisible();
    await expect(
      page.getByText("The pool setup doesn't match a standard configuration."),
    ).toBeVisible();
    await expect(page.getByText("Tax not reported")).toBeVisible();
    await expect(page.getByText(/v5 \(clanker_tax\) tokens only/)).toBeVisible();
    await expect(page.getByText(/does not mean it has no tax/)).toBeVisible();
  });
  test("tax and warning facts stay on every tab", async ({ page }) => {
    for (const tab of ["holders", "trades", "chart"]) {
      await page.goto(`/token/${NO_HOLDERS_TOKEN}?tab=${tab}`);
      await expect(page.getByText("UNUSUAL_POSITIONS", { exact: true }), tab).toBeVisible();
      await expect(page.getByText("Tax not reported"), tab).toBeVisible();
    }
  });
  test("top traders tab: recorded wallets with BaseScan links and the source's figures", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=traders`);
    await expect(page.getByRole("heading", { name: "Top traders", exact: true })).toBeVisible();
    await expect(page.getByRole("row")).toHaveCount(5); // header + 4 recorded wallets (24h, volume)
    const link = page.locator("tbody a").first();
    await expect(link).toHaveAttribute(
      "href",
      /^https:\/\/basescan\.org\/address\/0x[0-9a-f]{40}$/,
    );
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(page.getByText(/it says they come from Codex/)).toBeVisible();
    await expect(page.getByText(/not a measure of skill, advice/)).toBeVisible();
    await expect(page.getByText("no sells").first()).toBeVisible();
    await expect(page.getByText(/Buy \d+% · Sell \d+%/)).toBeVisible();
    const period = page.getByRole("navigation", { name: "Trader period" });
    await expect(period.getByRole("link", { name: "Last 24 hours" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });
  test("top traders tab: period and ranking links reload the recorded view", async ({ page }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=traders`);
    await page
      .getByRole("navigation", { name: "Trader period" })
      .getByRole("link", { name: "Last 30 days" })
      .click();
    await expect(page).toHaveURL(/\?tab=traders&period=month$/);
    await expect(page.getByRole("row")).toHaveCount(51);
    await page
      .getByRole("navigation", { name: "Trader ranking" })
      .getByRole("link", { name: "Biggest realized loss" })
      .click();
    await expect(page).toHaveURL(/\?tab=traders&period=month&sort=loss$/);
    await expect(
      page
        .getByRole("navigation", { name: "Trader ranking" })
        .getByRole("link", { name: "Biggest realized loss" }),
    ).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("row")).toHaveCount(51);
  });
  test("top traders tab: a short ranking (24h profit) lists only what the source returned", async ({
    page,
  }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=traders&sort=profit`);
    await expect(page.getByRole("row")).toHaveCount(2); // header + 1 wallet
  });
  test("top traders tab: an indexed token with no wallets says so and keeps the links", async ({
    page,
  }) => {
    await page.goto(`/token/${TAX_TOKEN}?tab=traders`);
    await expect(page.getByText(/lists no wallets for this period/)).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Trader ranking" })).toBeVisible();
  });
  test("top traders tab: a listed token the endpoint does not know shows a clear message", async ({
    page,
  }) => {
    await page.goto(`/token/${NO_HOLDERS_TOKEN}?tab=traders`);
    await expect(page.getByText(/no trader information for this token/)).toBeVisible();
  });
  test("top traders tab: invalid parameters are rejected and an unknown token is not-found", async ({
    page,
  }) => {
    for (const qs of [
      "&period=year",
      "&period=Day",
      "&period=day&period=week",
      "&sort=best",
      "&sort=",
      "&cursor=abc",
      "&tf=60",
    ]) {
      await page.goto(`/token/${TRADING_TOKEN}?tab=traders${qs}`);
      await expect(page.getByRole("alert").filter({ hasText: "not valid" }), qs).toBeVisible();
    }
    for (const qs of ["?tab=holders&period=day", "?tab=chart&sort=volume", "?period=day"]) {
      await page.goto(`/token/${TRADING_TOKEN}${qs}`);
      await expect(page.getByRole("alert").filter({ hasText: "not valid" }), qs).toBeVisible();
    }
    await page.goto(`/token/${UNKNOWN_TOKEN}?tab=traders`);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
  });
  test("a well-formed address that is not a Clanker token shows not-found", async ({ page }) => {
    // Whether a token exists is only known after the upstream lookup, which happens after the
    // response has started streaming, so this case is a "soft" 404 (status 200, noindex).
    await page.goto(`/token/${UNKNOWN_TOKEN}`);
    await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  });
});

test.describe("token page on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the holders table fits without sideways scrolling", async ({ page }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=holders`);
    await expect(page.getByRole("table")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByRole("columnheader", { name: "Tokens" })).toBeHidden();
  });
  test("the trades table fits without sideways scrolling", async ({ page }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=trades`);
    await expect(page.getByRole("table")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByRole("columnheader", { name: "Wallet" })).toBeHidden();
  });
  test("the chart fits without sideways scrolling and keeps a readable size", async ({ page }) => {
    await page.goto(`/token/${TRADING_TOKEN}?tab=chart`);
    const chart = page.getByRole("img", { name: /Candlestick chart/ });
    await expect(chart).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const box = await chart.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(390);
    expect(box!.height).toBeGreaterThan(120);
    const nav = page.getByRole("navigation", { name: "Chart timeframe" });
    for (const l of await nav.getByRole("link").all()) {
      const b = await l.boundingBox();
      expect(b!.x + b!.width).toBeLessThanOrEqual(390);
    }
  });
  test("the tax and warning facts fit without sideways scrolling", async ({ page }) => {
    await page.goto(`/token/${NO_HOLDERS_TOKEN}`);
    await expect(page.getByText("UNUSUAL_POSITIONS", { exact: true })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
  test("the top traders table fits without sideways scrolling and keeps the key columns", async ({
    page,
  }) => {
    for (const qs of ["", "&period=month"]) {
      await page.goto(`/token/${TRADING_TOKEN}?tab=traders${qs}`);
      await expect(page.getByRole("table")).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, qs).toBeLessThanOrEqual(0);
    }
    await expect(page.getByRole("columnheader", { name: "Wallet" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Volume" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Realized" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Bought" })).toBeHidden();
    const nav = page.getByRole("navigation", { name: "Trader period" });
    for (const l of await nav.getByRole("link").all()) {
      const b = await l.boundingBox();
      expect(b!.x + b!.width).toBeLessThanOrEqual(390);
    }
  });
  test("the market analysis fits without sideways scrolling", async ({ page }) => {
    await page.goto(`/token/${TRADING_TOKEN}`);
    await expect(page.getByRole("heading", { name: "Market analysis" })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("discover page", () => {
  test("lists the recorded tokens with tax and warnings in every row, and one tax note", async ({
    page,
  }) => {
    await page.goto("/?sortBy=deployed-at");
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(7);
    await expect(rows.filter({ hasText: "BLUE" })).toContainText("Buy 3% · Sell 4%");
    await expect(rows.filter({ hasText: "NBR" })).toContainText("UNUSUAL_POSITIONS");
    for (const row of await rows.all()) {
      await expect(row).toContainText(/Buy \d+(\.\d+)?% · Sell|Tax not reported/);
      await expect(row).toContainText(/No warning tags returned|[A-Z]+(_[A-Z]+)+/);
    }
    await expect(page.getByText(/not the total cost/)).toHaveCount(1);
  });
  test("freshness is stated once above the list, not on every row", async ({ page }) => {
    await page.goto("/?sortBy=deployed-at");
    await expect(page.getByText(/Market data updated/)).toHaveCount(1);
    await expect(page.locator("tbody")).not.toContainText(/may be outdated|Updated \d+/);
    await expect(page.getByRole("columnheader", { name: "Age" })).toBeVisible();
    // The recorded snapshot is fixed in time, so it is always older than 20 minutes: the marker is
    // text ("old") beside the price, not only a colour. The Age column is time since launch.
    await expect(page.locator("tbody tr").first()).toContainText(/\$[\d.,]+\s*· old/);
  });
  test("an empty search explains itself and offers a way back", async ({ page }) => {
    // A well-formed address that no fixture token has: the recorded list filters to nothing.
    await page.goto(`/?q=${UNKNOWN_TOKEN}&type=tax`);
    await expect(page.getByText(/No tokens match/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Reset search" })).toHaveAttribute("href", "/");
    await expect(page.getByRole("link", { name: "Show all launch types" })).toBeVisible();
  });
  test("a real warning tag stays on one line on desktop (phones may break it)", async ({
    page,
  }) => {
    await page.goto("/?sortBy=deployed-at");
    const tag = page.locator("tbody").getByText("UNUSUAL_POSITIONS");
    await expect(tag).toBeVisible();
    const box = await tag.boundingBox();
    expect(box!.height).toBeLessThan(30); // one 12px line plus padding, not two
  });
  test("the default Trending list shows the recorded tokens with ranks", async ({ page }) => {
    await page.goto("/");
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(7);
    await expect(rows.first()).toContainText("1");
  });
  test("sortable headers and chips are links that keep the other choices", async ({ page }) => {
    await page.goto("/?sortBy=volume-h24&type=tax");
    const volume = page.getByRole("columnheader", { name: /24h volume/ });
    await expect(volume).toHaveAttribute("aria-sort", "descending");
    await expect(volume.getByRole("link")).toHaveAttribute(
      "href",
      "/?sortBy=volume-h24&sort=asc&type=tax",
    );
    await page.getByRole("link", { name: /^Active/ }).click();
    await expect(page).toHaveURL(/sortBy=tx-h24/);
    await expect(page).toHaveURL(/type=tax/);
    await expect(page.getByRole("columnheader", { name: /24h trades/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
  });
  test("an address search does not offer column sorting, which the source ignores for it", async ({
    page,
  }) => {
    await page.goto(`/?q=${TAX_TOKEN}`);
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await expect(page.getByRole("columnheader", { name: "24h volume" })).toBeVisible();
    await expect(page.locator("thead").getByRole("link")).toHaveCount(0);
    await expect(page.locator("thead [aria-sort]")).toHaveCount(0);
    await expect(page.getByText(/column headers do not sort it/)).toBeVisible();
  });
  test("the 24h trades column is visible with a real count or Unavailable", async ({ page }) => {
    await page.goto("/?sortBy=tx-h24");
    await expect(page.getByRole("columnheader", { name: /24h trades/ })).toBeVisible();
    for (const row of await page.locator("tbody tr").all())
      await expect(row).toContainText(/\b\d[\d,]*\b|Unavailable/);
  });
  test("a page past the recorded data says so and links back to the first page", async ({
    page,
  }) => {
    await page.goto("/?offset=20");
    await expect(page.getByText("There are no more tokens on this page.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to the first page" })).toHaveAttribute(
      "href",
      "/",
    );
  });
  test("legacy view and cursor parameters are refused, not silently ignored", async ({ page }) => {
    for (const qs of [
      "?view=new",
      "?cursor=abc",
      "?offset=7",
      "?offset=1020",
      "?sortBy=trending&sort=asc",
    ]) {
      await page.goto(`/${qs}`);
      await expect(page.getByRole("alert").filter({ hasText: "That search" }), qs).toBeVisible();
    }
  });
  test("an invalid query gets a generic message and a reset link", async ({ page }) => {
    await page.goto("/?sortBy=evil");
    await expect(page.getByRole("alert").filter({ hasText: "That search" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Reset" })).toHaveAttribute("href", "/");
  });
  test("unknown or repeated parameters are refused", async ({ page }) => {
    for (const qs of ["?foo=bar", "?q=ab&q=cd", "?type=v4", "?q=a"]) {
      await page.goto(`/${qs}`);
      await expect(page.getByRole("alert").filter({ hasText: "That search" }), qs).toBeVisible();
    }
  });
  test("renders the heading, views and search form, hydrates with no CSP violations, only a connect-wallet button and no trade controls", async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on("console", (m) => {
      if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    await page.goto("/?sortBy=deployed-at", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: /^New/ })).toHaveAttribute("aria-current", "page");
    await expect(page.getByLabel(/Search/)).toBeVisible();
    const text = (await page.locator("body").innerText()).toLowerCase();
    // Phase 3 adds the read-only connect button; trading, signing and approval controls stay absent.
    await expect(page.getByRole("button", { name: "Connect wallet" })).toBeVisible();
    expect(text).not.toMatch(/swap now|buy now|sell now|sign |approve|send /);
    // Next's own route announcer sets its style through the CSSOM, which the CSP allows.
    const styled = await page.evaluate(() =>
      [...document.querySelectorAll("[style]")].map((e) => e.tagName.toLowerCase()),
    );
    expect(styled.filter((tag) => tag !== "next-route-announcer")).toEqual([]);
    // The only pictures are Bodycount's own inline SVG logo and token logos from the reviewed
    // hosts (src/lib/token-image.ts; see e2e/token-logos.spec.ts).
    const imgSrcs = await page
      .locator("img")
      .evaluateAll((els) => els.map((e) => e.getAttribute("src")));
    expect(imgSrcs.some((src) => /^data:image\/svg\+xml;utf8,/.test(src ?? ""))).toBe(true);
    for (const src of imgSrcs) {
      expect(src).toMatch(
        /^(data:image\/svg\+xml;utf8,.+|https:\/\/(clankerworld\.mypinata\.cloud|imagedelivery\.net|ipfs\.io)\/.+)$/,
      );
    }
    expect(problems).toEqual([]);
  });
  test("the search form is a plain GET form", async ({ page }) => {
    await page.goto("/");
    const form = page.locator("form");
    await expect(form).toHaveAttribute("method", "get");
    await expect(form).toHaveAttribute("action", "/");
  });
});

// Last on purpose: it uses its own client key (x-real-ip), so the count is exact and independent
// of every other test, and it exhausts only that key.
test.describe("page rate limit", () => {
  test("limits a client once per page request: the 61st is refused, not the 31st", async ({
    request,
  }) => {
    const headers = { "x-real-ip": "198.51.100.77" };
    const bodies: string[] = [];
    for (let i = 0; i < 61; i++) {
      const res = await request.get(`/token/${TAX_TOKEN}`, { headers });
      bodies.push(await res.text());
      expect(res.status()).toBe(200);
    }
    expect(bodies[60]).toContain("Too many requests");
    expect(bodies.slice(0, 60).every((b) => b.includes("Happy Christmas"))).toBe(true);
    expect(bodies.slice(0, 60).some((b) => b.includes("Too many requests"))).toBe(false);
  });
  test("a different client is not affected", async ({ request }) => {
    const res = await request.get(`/token/${TAX_TOKEN}`, {
      headers: { "x-real-ip": "198.51.100.78" },
    });
    expect(await res.text()).toContain("Happy Christmas");
  });
});
