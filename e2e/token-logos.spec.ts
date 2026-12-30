import { expect, test, type Page } from "@playwright/test";

/**
 * Token logos on the cards, table rows and token page. The recorded fixtures carry the API's real
 * `img_url` values; the browser never reaches the real image hosts here: every request to them is
 * answered with a local stand-in picture (or refused, to test the fallback), so these tests do not
 * depend on third-party servers.
 */
const LOGO_HOSTS = ["clankerworld.mypinata.cloud", "imagedelivery.net", "ipfs.io"];
const STAND_IN = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="32" fill="#22c55e"/></svg>',
);

async function serveLogos(page: Page, mode: "serve" | "fail" = "serve") {
  const hits: string[] = [];
  for (const host of LOGO_HOSTS) {
    await page.route(`https://${host}/**`, (route) => {
      hits.push(route.request().url());
      return mode === "serve"
        ? route.fulfill({ status: 200, contentType: "image/svg+xml", body: STAND_IN })
        : route.abort("failed");
    });
  }
  return hits;
}

function watchProblems(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  return problems;
}

test.describe("token logos", () => {
  test("table rows show each token's logo in the same 40px box, with no CSP violations", async ({
    page,
  }) => {
    const problems = watchProblems(page);
    const hits = await serveLogos(page);
    await page.goto("/?sortBy=deployed-at", { waitUntil: "networkidle" });
    const table = page.locator("table");
    const logos = table.locator('[data-token-avatar="logo"] img');
    await expect(logos).toHaveCount(7); // every recorded row has a logo on a reviewed host
    for (const img of await logos.all()) {
      await expect(img).toHaveJSProperty("complete", true);
      expect(await img.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(0);
      await expect(img).toHaveAttribute("referrerpolicy", "no-referrer");
      await expect(img).toHaveAttribute("alt", "");
      const box = await img.boundingBox();
      expect(box?.width).toBe(40);
      expect(box?.height).toBe(40);
    }
    expect(hits.length).toBeGreaterThan(0);
    for (const u of hits) expect(new URL(u).protocol).toBe("https:");
    expect(problems).toEqual([]);
  });

  test("the default Trending list asks no image host outside the reviewed list", async ({
    page,
  }) => {
    const problems = watchProblems(page);
    await serveLogos(page);
    const images: string[] = [];
    page.on("request", (r) => {
      if (r.resourceType() === "image") images.push(r.url());
    });
    await page.goto("/", { waitUntil: "networkidle" });
    const avatars = page.locator("table [data-token-avatar]");
    await expect(avatars).toHaveCount(7);
    for (const a of await avatars.all()) {
      const box = await a.boundingBox();
      expect(box?.width).toBe(40);
      expect(box?.height).toBe(40);
    }
    const origin = new URL(page.url()).host;
    expect(images.length).toBeGreaterThan(0);
    for (const u of images) {
      const { host } = new URL(u);
      expect(host === origin || LOGO_HOSTS.includes(host), u).toBe(true);
    }
    expect(problems).toEqual([]);
  });

  test("a logo that fails to load falls back to the placeholder without moving the layout", async ({
    page,
  }) => {
    await serveLogos(page, "fail");
    await page.goto("/?sortBy=deployed-at", { waitUntil: "networkidle" });
    const avatars = page.locator("table [data-token-avatar]");
    await expect(avatars).toHaveCount(7);
    await expect(page.locator("table [data-token-avatar='placeholder']")).toHaveCount(7);
    await expect(page.locator("table img")).toHaveCount(0);
    for (const a of await avatars.all()) {
      const box = await a.boundingBox();
      expect(box?.width).toBe(40);
      expect(box?.height).toBe(40);
    }
  });

  test("phone cards show the logo in the same box", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await serveLogos(page);
    await page.goto("/?sortBy=deployed-at", { waitUntil: "networkidle" });
    const cards = page.getByRole("list", { name: "Clanker tokens on Base" });
    const logos = cards.locator('[data-token-avatar="logo"] img');
    await expect(logos).toHaveCount(7);
    for (const img of await logos.all()) {
      const box = await img.boundingBox();
      expect(box?.width).toBe(40);
      expect(box?.height).toBe(40);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await context.close();
  });

  test("the token page header shows the logo in its 56px box", async ({ page }) => {
    const problems = watchProblems(page);
    await serveLogos(page);
    await page.goto("/token/0xa11e8702ffa9067b2655ebaa695593ee9ff0cccc", {
      waitUntil: "networkidle",
    });
    const img = page.locator('header [data-token-avatar="logo"] img');
    await expect(img).toHaveCount(1);
    const box = await img.boundingBox();
    expect(box?.width).toBe(56);
    expect(box?.height).toBe(56);
    expect(problems).toEqual([]);
  });
});
