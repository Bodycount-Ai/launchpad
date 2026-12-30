import { expect, test, type Page } from "@playwright/test";

/**
 * Wallet connection end-to-end, against the production build and a FAKE wallet injected before
 * the page loads (EIP-6963, as an extension does). This tests our code in a real browser with
 * the real CSP and hydration. It does NOT test any real wallet (MetaMask, Coinbase Wallet, ...):
 * that needs a manual check on a device. See docs/ARCHITECTURE.md.
 */
const ACCOUNT = "0xabcdef0123456789abcdef0123456789abcdef01";
const TOKEN = "0xa4CCdeaeB02e574aaF89EB39bCa73169327dcCcc";

interface FakeOptions {
  chainId?: string;
  accounts?: unknown;
  rejectAccounts?: boolean;
  name?: string;
  none?: boolean;
}

let client = 0;
test.beforeEach(async ({ context }) => {
  client += 1;
  await context.setExtraHTTPHeaders({ "x-real-ip": `192.0.2.${(client % 250) + 1}` });
});

async function installWallet(page: Page, options: FakeOptions = {}) {
  if (options.none) return;
  await page.addInitScript((o) => {
    const w = window as unknown as Record<string, unknown>;
    const calls: { method: string; params?: unknown }[] = [];
    const listeners: Record<string, ((...a: unknown[]) => void)[]> = {};
    let chainId = o.chainId ?? "0x2105";
    const provider = {
      async request(args: { method: string; params?: unknown }) {
        calls.push({ method: args.method, params: args.params });
        if (args.method === "eth_requestAccounts") {
          if (o.rejectAccounts) throw { code: 4001, message: "User rejected the request." };
          return o.accounts ?? ["0xAbCdEf0123456789aBcDeF0123456789AbCdEf01"];
        }
        if (args.method === "eth_chainId") return chainId;
        if (args.method === "wallet_switchEthereumChain") {
          chainId = (args.params as { chainId: string }[])[0].chainId;
          (listeners.chainChanged ?? []).forEach((l) => l(chainId));
          return null;
        }
        throw { code: 4200 };
      },
      on(e: string, l: (...a: unknown[]) => void) {
        (listeners[e] ??= []).push(l);
      },
      removeListener(e: string, l: (...a: unknown[]) => void) {
        listeners[e] = (listeners[e] ?? []).filter((x) => x !== l);
      },
    };
    const detail = Object.freeze({
      info: Object.freeze({
        uuid: "350670db-19fa-4704-a166-e52e178b59d2",
        name: o.name ?? "Fake Wallet",
        icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
        rdns: "com.example.fake",
      }),
      provider,
    });
    const announce = () =>
      window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
    window.addEventListener("eip6963:requestProvider", announce);
    announce();
    w.__fake = {
      calls,
      emit: (e: string, ...a: unknown[]) => (listeners[e] ?? []).forEach((l) => l(...a)),
      listenerCount: () => Object.values(listeners).reduce((n, l) => n + l.length, 0),
    };
  }, options);
}

const calls = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __fake: { calls: { method: string }[] } }).__fake.calls,
  );
const emit = (page: Page, event: string, value: unknown) =>
  page.evaluate(
    ([e, v]) =>
      (window as unknown as { __fake: { emit: (e: string, v: unknown) => void } }).__fake.emit(
        e as string,
        v,
      ),
    [event, value],
  );

async function connect(page: Page) {
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: "Connect Fake Wallet" }).click();
}

test.describe("wallet connection (fake injected wallet)", () => {
  test("loads with zero CSP violations, asks the wallet for nothing until pressed, then connects on Base", async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on("console", (m) => {
      if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    await installWallet(page);
    await page.goto("/", { waitUntil: "networkidle" });
    expect(await calls(page)).toEqual([]);
    await page.getByRole("button", { name: "Connect wallet" }).click();
    expect(await calls(page)).toEqual([]);
    await page.getByRole("button", { name: "Connect Fake Wallet" }).click();
    const header = page.getByRole("button", { name: /0xabcd…ef01/ });
    await expect(header).toBeVisible();
    await expect(header).toContainText("Base");
    await expect(page.getByRole("link", { name: new RegExp(ACCOUNT) })).toHaveAttribute(
      "href",
      `https://basescan.org/address/${ACCOUNT}`,
    );
    expect((await calls(page)).map((c) => c.method)).toEqual([
      "eth_requestAccounts",
      "eth_chainId",
    ]);
    expect(problems).toEqual([]);
  });

  test("only allowlisted wallet methods are ever sent, across connect, switch and disconnect", async ({
    page,
  }) => {
    await installWallet(page, { chainId: "0x1" });
    await connect(page);
    await expect(page.getByText("Wrong network (chain 1)")).toBeVisible();
    await page.getByRole("button", { name: "Switch to Base" }).click();
    await expect(page.getByRole("button", { name: /0xabcd…ef01/ })).toContainText("Base");
    await page.getByRole("button", { name: "Disconnect" }).click();
    const methods = (await calls(page)).map((c) => c.method);
    expect(methods).toEqual([
      "eth_requestAccounts",
      "eth_chainId",
      "wallet_switchEthereumChain",
      "eth_chainId",
    ]);
    expect(
      await page.evaluate(() =>
        (window as unknown as { __fake: { listenerCount(): number } }).__fake.listenerCount(),
      ),
    ).toBe(0);
  });

  test("follows account and network changes made in the wallet, and rejects garbage", async ({
    page,
  }) => {
    await installWallet(page);
    await connect(page);
    const header = page.getByRole("button", { name: /0xabcd…ef01/ });
    await expect(header).toContainText("Base");
    await emit(page, "chainChanged", "0x1");
    await expect(header).toContainText("Wrong network");
    await emit(page, "accountsChanged", ["0x1111111111111111111111111111111111111111"]);
    await expect(page.getByRole("button", { name: /0x1111…1111/ })).toBeVisible();
    await emit(page, "accountsChanged", [{ not: "an address" }]);
    await expect(page.getByRole("button", { name: "Connect wallet" })).toBeVisible();
  });

  test("a declined connection shows a fixed message and connects nothing", async ({ page }) => {
    await installWallet(page, { rejectAccounts: true });
    await connect(page);
    await expect(page.getByText("The request was declined in your wallet.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Connect wallet" })).toBeVisible();
  });

  test("without a wallet it offers to open this page in a wallet app", async ({ page }) => {
    await installWallet(page, { none: true });
    await page.goto("/most-wanted", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await expect(page.getByText(/No wallet in this browser/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Open in MetaMask" })).toHaveAttribute(
      "href",
      "https://link.metamask.io/dapp/www.bodycountai.lol/most-wanted",
    );
  });

  test("a hostile wallet name is shown as text and runs nothing", async ({ page }) => {
    await installWallet(page, { name: '<img src=x onerror="window.__pwned=1">Evil' });
    await page.goto("/", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await expect(page.getByRole("button", { name: /Connect <img/ })).toBeVisible();
    await page.waitForTimeout(300);
    expect(
      await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned ?? null),
    ).toBeNull();
  });

  test("stays connected across in-app navigation, is gone after a reload, and stores nothing", async ({
    page,
  }) => {
    await installWallet(page);
    await connect(page);
    await expect(page.getByRole("button", { name: /0xabcd…ef01/ })).toBeVisible();
    await page.keyboard.press("Escape");
    // A client-side navigation (a link click) keeps the connection: the header is not remounted.
    // A token link in the list (the movers strip above it scrolls, so its links never hold still).
    await page.locator('table a[href^="/token/"]').first().click();
    await page.waitForURL(/\/token\/0x/);
    await expect(page.getByRole("button", { name: /0xabcd…ef01/ })).toBeVisible();
    // A full load starts disconnected: nothing was stored.
    await page.goto(`/token/${TOKEN}`, { waitUntil: "networkidle" });
    await expect(page.getByRole("button", { name: "Connect wallet" })).toBeVisible();
    const stored = await page.evaluate(() => ({
      local: Object.keys(localStorage).length,
      session: Object.keys(sessionStorage).length,
      cookies: document.cookie,
    }));
    expect(stored).toEqual({ local: 0, session: 0, cookies: "" });
  });

  test("on a phone the header and panel fit the screen, connected or not", async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { "x-real-ip": "192.0.2.250" },
    });
    const page = await context.newPage();
    await installWallet(page, { chainId: "0x1" });
    await page.goto("/", { waitUntil: "networkidle" });
    const overflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Connect wallet" }).click();
    expect(await overflow()).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Connect Fake Wallet" }).click();
    await expect(page.getByRole("button", { name: "Switch to Base" })).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
    const box = await page.getByRole("button", { name: "Switch to Base" }).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    await context.close();
  });
});
