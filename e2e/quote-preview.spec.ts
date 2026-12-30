import { expect, test } from "@playwright/test";

/**
 * The read-only buy quote card in a real browser. The e2e server runs in fixture mode, where the quote
 * route refuses to answer (a recorded number must never look like a live quote), so this proves
 * the panel's wiring, its CSP cleanliness and that it can only ever issue a GET.
 */
const TOKEN = "0xA11e8702FFA9067B2655eBAA695593Ee9ff0cccc"; // BLUE, a recorded fixture token

test("the buy quote card sends one GET, shows no figures in fixture mode, and has no working trade button", async ({
  page,
  context,
}) => {
  await context.setExtraHTTPHeaders({ "x-real-ip": "203.0.113.201" });
  const problems: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  const quoteRequests: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/quote")) quoteRequests.push({ method: r.method(), url: r.url() });
  });

  await page.goto(`/token/${TOKEN}`, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: /^Buy or sell / })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Smash" })).toHaveAttribute("aria-selected", "true");
  const card = page.getByRole("region", { name: "Buy quote" });
  await expect(card).toBeVisible();
  // One swap card: what you pay on top, what you receive under it.
  await expect(card.getByText("You pay")).toBeVisible();
  await expect(card.getByText("You receive (estimated)")).toBeVisible();
  // Outside fork mode the buy button is shown but cannot be pressed.
  await expect(page.getByRole("button", { name: /^Buy / })).toBeDisabled();
  await expect(page.getByText(/Quote only\. Nothing can be bought/)).toBeVisible();
  expect(quoteRequests).toEqual([]); // nothing is requested until the user asks

  await expect(card.getByRole("button", { name: "Enter an amount" })).toBeDisabled();
  await page.getByLabel("ETH to spend").fill("0.1");
  await card.getByRole("button", { name: "Get quote" }).click();

  await expect(page.getByText(/Quotes are not available in test-data mode/)).toBeVisible();
  await expect(page.getByText("Expected to receive")).toHaveCount(0);
  expect(quoteRequests).toHaveLength(1);
  expect(quoteRequests[0].method).toBe("GET");
  expect(quoteRequests[0].url).toContain("amountIn=100000000000000000");
  expect(quoteRequests[0].url).toContain("slippageBps=100");

  // The only trade-like button is the stand-in "Buy <symbol>", and it cannot be pressed.
  const tradeButtons = page.getByRole("button", { name: /buy|swap|trade|approve|sign/i });
  await expect(tradeButtons).toHaveCount(1);
  await expect(tradeButtons).toBeDisabled();
  expect(problems).toEqual([]);
});
