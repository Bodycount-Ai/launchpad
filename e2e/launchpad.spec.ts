import { expect, test, type Page } from "@playwright/test";

/**
 * The launch studio and the creator page in fixture mode. Launching and claiming are off there
 * (no trade mode), and nothing here presses an AI button, so no outside service is reached.
 */

let client = 0;
test.beforeEach(async ({ context }) => {
  client += 1;
  await context.setExtraHTTPHeaders({ "x-real-ip": `198.51.100.${(client % 250) + 1}` });
});

function watchCsp(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

test("the launch studio renders, hydrates with no CSP violations, and starts with the idea step", async ({
  page,
}) => {
  const problems = watchCsp(page);
  await page.goto("/launch", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Drop one");
  await expect(page.getByRole("button", { name: /Generate with AI/ })).toBeVisible();
  // Writing it yourself skips the AI and shows the editable draft and the off switch for launching.
  await page.getByRole("button", { name: /write it myself/i }).click();
  await expect(page.getByText(/Launching isn.t switched on for this site yet/)).toBeVisible();
  expect(problems).toEqual([]);
});

test("the creator page explains claiming and asks for a wallet before showing fees", async ({
  page,
}) => {
  const problems = watchCsp(page);
  await page.goto("/creator", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Your cut");
  await expect(page.getByText("Connect your wallet to see your fees.")).toBeVisible();
  expect(problems).toEqual([]);
});

test("a creator lookup lists what Clanker lists for the wallet (none in fixture mode)", async ({
  page,
}) => {
  await page.goto("/creator", { waitUntil: "networkidle" });
  await page
    .getByLabel("Creator wallet address")
    .fill("0x9999999999999999999999999999999999999999");
  await page.getByRole("button", { name: "Look up" }).click();
  await expect(page).toHaveURL(/\/creator\?address=0x9{40}$/);
  await expect(page.getByText("Clanker lists no tokens created by this wallet.")).toBeVisible();
});

test("the creator page refuses malformed addresses and unknown parameters", async ({ page }) => {
  for (const q of [
    "?address=0x12",
    "?address=0x9999999999999999999999999999999999999999&x=1",
    "?page=2",
  ]) {
    await page.goto(`/creator${q}`);
    await expect(page.getByText("That page address is not valid")).toBeVisible();
  }
});
