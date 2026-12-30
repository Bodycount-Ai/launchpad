import { expect, test } from "@playwright/test";

/**
 * The swap card in a real browser, on a phone-sized screen and on a desktop one. The e2e server
 * runs in fixture mode, so trading is off and the card is the read-only quote card: this checks
 * the layout and controls a new user meets (direction, switch arrow, slippage, main button), not
 * any trade. Nothing here can send, sign or approve.
 */
const TOKEN = "0xA11e8702FFA9067B2655eBAA695593Ee9ff0cccc"; // BLUE, a recorded fixture token

test.describe("swap card on a phone", () => {
  test.use({ viewport: { width: 375, height: 740 } });

  test("fits the screen, reads top to bottom, and the arrow switches buy to sell", async ({
    page,
    context,
  }) => {
    await context.setExtraHTTPHeaders({ "x-real-ip": "203.0.113.203" });
    const problems: string[] = [];
    page.on("console", (m) => {
      if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));

    await page.goto(`/token/${TOKEN}`, { waitUntil: "networkidle" });
    const card = page.getByRole("region", { name: "Buy quote" });
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeVisible();

    // Nothing on the page is wider than the screen (no sideways scrolling on a phone).
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    // "You pay" sits above "You receive", and both fit inside the screen width.
    const pay = await card.getByText("You pay").boundingBox();
    const receive = await card.getByText("You receive (estimated)").boundingBox();
    expect(pay && receive && pay.y < receive.y).toBe(true);
    const amount = await page.getByLabel("ETH to spend").boundingBox();
    expect(amount && amount.x >= 0 && amount.x + amount.width <= 375).toBe(true);

    // The main button is full width and big enough to press with a thumb.
    const main = card.getByRole("button", { name: "Enter an amount" });
    await expect(main).toBeDisabled();
    const box = await main.boundingBox();
    expect(box && box.height >= 44).toBe(true);

    // Slippage is folded away by default and opens with the choices and its range.
    const slippage = card.getByRole("button", { name: /Max slippage/ });
    await expect(slippage).toHaveAttribute("aria-expanded", "false");
    await slippage.click();
    await expect(slippage).toHaveAttribute("aria-expanded", "true");
    await expect(card.getByRole("button", { name: "1%", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(card.getByLabel(/Custom slippage/)).toBeVisible();

    // The arrow between the boxes opens the Sell side, where the token is on top.
    await card.getByRole("button", { name: "Switch to selling BLUE for ETH" }).click();
    await expect(page.getByRole("tab", { name: "Ghost it" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const sellCard = page.getByRole("region", { name: "Sell quote" });
    await expect(sellCard).toBeVisible();
    await expect(sellCard.getByText("You sell")).toBeVisible();
    await expect(page.getByLabel("BLUE to sell")).toBeVisible();
    await sellCard.getByRole("button", { name: "Switch to buying BLUE with ETH" }).click();
    await expect(page.getByRole("tab", { name: "Smash" })).toHaveAttribute("aria-selected", "true");

    expect(problems).toEqual([]);
  });
});

test("without a wallet, the card offers no MAX and the disabled trade button says why", async ({
  page,
  context,
}) => {
  await context.setExtraHTTPHeaders({ "x-real-ip": "203.0.113.204" });
  await page.goto(`/token/${TOKEN}`, { waitUntil: "networkidle" });
  const card = page.getByRole("region", { name: "Buy quote" });
  await expect(card).toBeVisible();
  await expect(page.getByRole("button", { name: /Use your whole balance/ })).toHaveCount(0);
  const trade = page.getByRole("button", { name: /^Buy / });
  await expect(trade).toBeDisabled();
  await expect(
    page
      .getByRole("tabpanel", { name: "Smash" })
      .getByText(/Trading is switched off on this server/),
  ).toBeVisible();
});
