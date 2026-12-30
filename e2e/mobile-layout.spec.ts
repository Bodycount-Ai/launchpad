import { crc32, deflateSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";

/**
 * Phone layout and the launch draft, against the production build in fixture mode.
 *
 * The header scrolls away on phones (wallet in-app browsers drew a sticky header over the page),
 * the footer leaves room for a browser's own bottom bars, nothing is wider than a small phone,
 * and the launch preview follows the draft as it is edited. The AI calls are answered here by
 * test routes, so no outside service is reached; launching stays off (no trade mode).
 */

let client = 0;
test.beforeEach(async ({ context }) => {
  client += 1;
  await context.setExtraHTTPHeaders({ "x-real-ip": `203.0.113.${(client % 250) + 1}` });
});

const PHONE = { width: 375, height: 667 };
const SMALL_PHONE = { width: 360, height: 640 };

async function installWallet(page: Page) {
  await page.addInitScript(() => {
    const provider = {
      async request(args: { method: string }) {
        if (args.method === "eth_requestAccounts") {
          return ["0x9370aBcDeF0123456789aBcDeF0123456789a3bc"];
        }
        if (args.method === "eth_chainId") return "0x2105";
        throw { code: 4200 };
      },
      on() {},
      removeListener() {},
    };
    const detail = Object.freeze({
      info: Object.freeze({
        uuid: "6f7e1c1a-7d0b-4a5e-9a64-1b0f3e6c2d11",
        name: "Fake Wallet",
        icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
        rdns: "com.example.fake",
      }),
      provider,
    });
    const announce = () =>
      window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
    window.addEventListener("eip6963:requestProvider", announce);
    announce();
  });
}

const overflowX = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("on a phone the header sits above the heading and scrolls away with the page", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto("/launch", { waitUntil: "networkidle" });
  const header = page.locator("header").first();
  const h1 = page.getByRole("heading", { level: 1 });
  const hb = (await header.boundingBox())!;
  const tb = (await h1.boundingBox())!;
  expect(hb.y + hb.height).toBeLessThanOrEqual(tb.y);

  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  const after = (await header.boundingBox())!;
  expect(after.y + after.height).toBeLessThanOrEqual(0);
});

test("on a desktop the header stays at the top while scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/launch", { waitUntil: "networkidle" });
  await page.mouse.wheel(0, 400);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  const box = (await page.locator("header").first().boundingBox())!;
  expect(Math.round(box.y)).toBe(0);
});

test("on a phone the footer leaves room below it for the browser's own bottom bars", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto("/launch", { waitUntil: "networkidle" });
  const pad = await page
    .locator("footer > div")
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
  expect(pad).toBeGreaterThanOrEqual(144);

  await page.setViewportSize({ width: 1280, height: 800 });
  const desktopPad = await page
    .locator("footer > div")
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom));
  expect(desktopPad).toBeLessThanOrEqual(32);
});

for (const path of ["/", "/launch", "/creator"]) {
  test(`${path} is no wider than a small phone, with a wallet connected`, async ({ page }) => {
    await installWallet(page);
    await page.setViewportSize(SMALL_PHONE);
    await page.goto(path, { waitUntil: "networkidle" });
    await page.locator("header").getByRole("button", { name: "Connect wallet" }).click();
    await page.getByRole("button", { name: "Connect Fake Wallet" }).click();
    await expect(page.locator("header button").filter({ hasText: "0x9370" })).toBeVisible();
    // Close the wallet panel, then measure.
    await page.keyboard.press("Escape");
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
    const header = (await page.locator("header").first().boundingBox())!;
    expect(header.height).toBeLessThanOrEqual(65);
  });
}

test("the launch preview follows the draft as each field is edited", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto("/launch", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /write it myself/i }).click();
  const preview = page.getByRole("complementary");
  await expect(preview.getByText("Your token")).toBeVisible();

  await page.getByLabel("Name").fill("Night Frog");
  await page.getByLabel("Ticker").fill("frog3");
  await expect(preview.getByText("Night Frog")).toBeVisible();
  await expect(preview.getByText("$FROG3")).toBeVisible();

  await page.getByLabel("Name").fill("Day Frog");
  await expect(preview.getByText("Day Frog")).toBeVisible();
  await expect(preview.getByText("Night Frog")).toHaveCount(0);

  await page.getByLabel("Name").fill("");
  await expect(preview.getByText("Your token")).toBeVisible();
});

/** A small real PNG (a colour gradient), built here so no picture file is checked in. */
function gradientPng(side = 96): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < side; y++) {
    const row = Buffer.alloc(1 + side * 3);
    for (let x = 0; x < side; x++) row.set([(x * 255) / side, 120, (y * 255) / side], 1 + x * 3);
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("an uploaded logo shows in the form and the preview, and can be removed and chosen again", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto("/launch", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /write it myself/i }).click();
  const picker = page.locator('input[type="file"]');
  const formLogo = page.getByRole("img", { name: "Token logo" });
  const previewLogo = page.getByRole("complementary").locator("img");
  const logo = { name: "logo.png", mimeType: "image/png", buffer: gradientPng() };

  await picker.setInputFiles(logo);
  await expect(formLogo).toHaveAttribute("src", /^data:image\/(webp|jpeg);base64,/);
  await expect(previewLogo).toHaveAttribute("src", /^data:image\/(webp|jpeg);base64,/);
  // The picker is cleared, so the same picture can be chosen again after Remove.
  await expect(picker).toHaveValue("");

  await page.getByRole("button", { name: "Remove" }).click();
  await expect(formLogo).toHaveCount(0);
  await expect(previewLogo).toHaveCount(0);
  await picker.setInputFiles(logo);
  await expect(formLogo).toBeVisible();
  await expect(previewLogo).toHaveCount(1);

  await picker.setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("hi"),
  });
  await expect(
    page.getByText("The logo must be a PNG, JPEG, WebP or GIF under 1 MB."),
  ).toBeVisible();
  await expect(formLogo).toBeVisible();
});

test("an AI draft fills the form and the preview, and edits to it update the preview", async ({
  page,
}) => {
  await page.route("**/api/launch/concept", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          name: "Three AM Frog",
          symbol: "TAMF",
          description: "A frog who only trades when everyone else is asleep.",
          tagline: "Ribbit at the close.",
          logoPrompt: "a sleepy green frog at a trading desk",
          vibes: ["night", "frog"],
        },
        generatedBy: "ai",
      }),
    }),
  );
  await page.route("**/api/launch/logo", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "ai_unavailable", detail: "gateway_timeout" }),
    }),
  );
  await page.setViewportSize(PHONE);
  await page.goto("/launch", { waitUntil: "networkidle" });
  await page.getByLabel("1. What's the meme?").fill("a frog who only trades at 3am");
  await page.getByRole("button", { name: "Generate with AI" }).click();

  const preview = page.getByRole("complementary");
  await expect(page.getByLabel("Name")).toHaveValue("Three AM Frog");
  await expect(preview.getByText("Three AM Frog")).toBeVisible();
  await expect(preview.getByText("$TAMF")).toBeVisible();

  await page.getByLabel("Name").fill("Four AM Frog");
  await page.getByLabel("Ticker").fill("FAMF");
  await expect(preview.getByText("Four AM Frog")).toBeVisible();
  await expect(preview.getByText("$FAMF")).toBeVisible();
  // The logo failure is shown with its short code.
  await expect(page.getByText(/didn.t answer just now.*code: gateway_timeout/)).toBeVisible();
});

test("a failed AI draft shows the server's short code so the cause can be told apart", async ({
  page,
}) => {
  await page.route("**/api/launch/concept", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "ai_unavailable", detail: "gateway_401" }),
    }),
  );
  await page.goto("/launch", { waitUntil: "networkidle" });
  await page.getByLabel("1. What's the meme?").fill("a cat meme");
  await page.getByRole("button", { name: "Generate with AI" }).click();
  await expect(
    page.getByText(/AI writing isn.t available on this site yet.*\(code: gateway_401\)/),
  ).toBeVisible();
});

test("an AI service that wants account set-up says AI writing isn't available and opens the form", async ({
  page,
}) => {
  await page.route("**/api/launch/concept", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: "ai_unavailable",
        detail: "gateway_403_customer_verification_required",
      }),
    }),
  );
  await page.goto("/launch", { waitUntil: "networkidle" });
  await page.getByLabel("1. What's the meme?").fill("a cat meme");
  await page.getByRole("button", { name: "Generate with AI" }).click();
  await expect(page.getByText(/AI writing isn.t available on this site yet/)).toBeVisible();
  await expect(page.getByText(/didn.t answer just now/)).toHaveCount(0);
  await expect(page.getByLabel("Name")).toBeVisible();
});

test("Cloudflare's too-many-requests answer names the daily allowance and opens the form", async ({
  page,
}) => {
  await page.route("**/api/launch/concept", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "ai_unavailable", detail: "cloudflare_429_4006" }),
    }),
  );
  await page.goto("/launch", { waitUntil: "networkidle" });
  await page.getByLabel("1. What's the meme?").fill("a cat meme");
  await page.getByRole("button", { name: "Generate with AI" }).click();
  await expect(page.getByText(/today.s free AI allowance is used up/)).toBeVisible();
  await expect(page.getByText(/didn.t answer just now/)).toHaveCount(0);
  await expect(page.getByLabel("Name")).toBeVisible();
});

/**
 * Pictures of the main pages on a phone and a desktop, for a person to look over (CI prints them
 * into its log). They assert nothing beyond the pages loading.
 */
for (const [label, size] of [
  ["phone", { width: 390, height: 844 }],
  ["desktop", { width: 1280, height: 800 }],
] as const) {
  test(`pictures of the pages on a ${label}`, async ({ page }) => {
    await page.route("**/api/launch/concept", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: {
            name: "Three AM Frog",
            symbol: "TAMF",
            description: "A frog who only trades when everyone else is asleep.",
            tagline: "Ribbit at the close.",
            logoPrompt: "a sleepy green frog at a trading desk",
            vibes: ["night", "frog"],
          },
          generatedBy: "ai",
        }),
      }),
    );
    await page.route("**/api/launch/logo", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "ai_unavailable", detail: "test_route" }),
      }),
    );
    await page.setViewportSize(size);
    const shot = (name: string) =>
      page.screenshot({
        path: `test-results/screens/${label}-${name}.jpg`,
        fullPage: true,
        type: "jpeg",
        quality: 60,
      });
    for (const [name, path] of [
      ["home", "/"],
      ["creator", "/creator"],
    ] as const) {
      await page.goto(path, { waitUntil: "networkidle" });
      await shot(name);
    }
    await page.goto("/launch", { waitUntil: "networkidle" });
    await shot("launch");
    await page.getByLabel("1. What's the meme?").fill("a frog who only trades at 3am");
    await page.getByRole("button", { name: "Generate with AI" }).click();
    await expect(page.getByLabel("Name")).toHaveValue("Three AM Frog");
    await shot("launch-draft");
    if (label === "phone") {
      // The end of the page with a stand-in for a wallet app's own bottom bars (about 140 px).
      await page.evaluate(() => {
        const bar = document.createElement("div");
        bar.style.cssText =
          "position:fixed;left:0;right:0;bottom:0;height:140px;background:rgba(80,80,90,.85);z-index:99";
        document.body.appendChild(bar);
        window.scrollTo(0, document.documentElement.scrollHeight);
      });
      await page.screenshot({
        path: `test-results/screens/${label}-launch-end-with-bottom-bar.jpg`,
        type: "jpeg",
        quality: 60,
      });
    }
  });
}
