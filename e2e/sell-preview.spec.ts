import { expect, test } from "@playwright/test";

/**
 * The sell-preview panel in a real browser. In fixture mode the sell-preview route refuses to
 * answer (a recorded number must never look like a live quote), so this proves the panel's wiring,
 * its CSP cleanliness and that it can only ever issue a GET.
 */
const TOKEN = "0xA11e8702FFA9067B2655eBAA695593Ee9ff0cccc"; // BLUE, a recorded fixture token
const SELLER = "0x00000000000000000000000000000000deadbeef";

test("the sell panel sends one GET, shows no figures in fixture mode, and has no working sell or approve button", async ({
  page,
  context,
}) => {
  await context.setExtraHTTPHeaders({ "x-real-ip": "203.0.113.202" });
  const problems: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  const sellRequests: { method: string; url: string }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/sell-preview")) sellRequests.push({ method: r.method(), url: r.url() });
  });

  await page.goto(`/token/${TOKEN}`, { waitUntil: "networkidle" });
  // The sell side sits behind the Sell tab of the buy/sell box, which opens on Buy.
  await expect(page.getByRole("heading", { name: "Sell quote" })).toBeHidden();
  await page.getByRole("tab", { name: "Ghost it" }).click();
  await expect(page.getByRole("heading", { name: "Sell quote" })).toBeVisible();
  // Outside fork mode the sell button is shown but cannot be pressed.
  await expect(page.getByRole("button", { name: /^Sell / })).toBeDisabled();
  await expect(page.getByText(/Quote only\. Nothing can be sold, approved or sent/)).toBeVisible();
  expect(sellRequests).toEqual([]); // nothing is requested until the user asks

  await expect(page.getByRole("button", { name: "Enter an amount" })).toBeDisabled();
  await page.getByRole("textbox", { name: /to sell$/ }).fill("1000");
  // no seller yet
  await expect(page.getByRole("button", { name: "Enter the seller address" })).toBeDisabled();
  await page.getByLabel("Seller address").fill(SELLER);
  await page.getByRole("button", { name: "Get quote" }).click();

  const panel = page.getByRole("region", { name: "Sell quote" });
  await expect(panel.getByText(/Quotes are not available in test-data mode/)).toBeVisible();
  await expect(panel.getByText("Expected to receive")).toHaveCount(0);
  expect(sellRequests).toHaveLength(1);
  expect(sellRequests[0].method).toBe("GET");
  expect(sellRequests[0].url).toContain("amountIn=1000000000000000000000");
  expect(sellRequests[0].url).toContain("slippageBps=100");
  expect(sellRequests[0].url).toContain(`sender=${SELLER}`);

  // The only sell-like button is the stand-in "Sell <symbol>", and it cannot be pressed.
  const sellButtons = page.getByRole("button", {
    name: /^(sell|swap|trade|approve|sign|send|permit)/i,
  });
  await expect(sellButtons).toHaveCount(1);
  await expect(sellButtons).toBeDisabled();
  expect(problems).toEqual([]);
});
