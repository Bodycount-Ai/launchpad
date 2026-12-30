import { expect, test, type Page } from "@playwright/test";

/**
 * Account balances end-to-end, against the production build (fixture data for the token list) and
 * a FAKE wallet with scripted balances injected before load. It tests our code in a real browser
 * with the real CSP; it does NOT test a real wallet or a real Base RPC. See docs/ARCHITECTURE.md.
 */
const A = "0xabcdef0123456789abcdef0123456789abcdef01";
const B = "0x1111111111111111111111111111111111111111";
const BLUE = "0xa11e8702ffa9067b2655ebaa695593ee9ff0cccc"; // held: 12.5 (18 decimals)
const TE = "0xa4ccdeaeb02e574aaf89eb39bca73169327dcccc"; // balance read as zero
const NBR = "0x5ca483d5142fbd287c0509dd57f9e835902ae63a"; // not a contract for the fake chain: unreadable
const EAT = "0x680bc6ed5c7222e2f29bdbc87f8e8f3400d8ce04"; // held: 1234.5 (6 decimals)

let client = 0;
test.beforeEach(async ({ context }) => {
  client += 1;
  await context.setExtraHTTPHeaders({ "x-real-ip": `198.18.0.${(client % 250) + 1}` });
});

async function installWallet(page: Page, chainId = "0x2105") {
  await page.addInitScript(
    ([startChain, A, B, BLUE, NBR, EAT]) => {
      const w = window as unknown as Record<string, unknown>;
      const calls: { method: string; params?: unknown }[] = [];
      const listeners: Record<string, ((...a: unknown[]) => void)[]> = {};
      let chain = startChain;
      const word = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");
      const eth: Record<string, bigint> = {
        [A]: BigInt("1500000000000000000"),
        [B]: BigInt("7000000000000000000"),
      };
      const held: Record<string, Record<string, bigint>> = {
        [BLUE]: { [A]: BigInt("12500000000000000000"), [B]: BigInt("3000000000000000000") },
        [EAT]: { [A]: BigInt("1234500000") },
      };
      const decimals: Record<string, bigint> = { [EAT]: BigInt(6) };
      const provider = {
        async request(args: { method: string; params?: unknown }) {
          calls.push({ method: args.method, params: args.params });
          const p = args.params as unknown[];
          switch (args.method) {
            case "eth_requestAccounts":
              return [(w.__account as string) ?? "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01"];
            case "eth_chainId":
              return chain;
            case "wallet_switchEthereumChain":
              chain = (p[0] as { chainId: string }).chainId;
              (listeners.chainChanged ?? []).forEach((l) => l(chain));
              return null;
            case "eth_getBalance":
              return "0x" + (eth[String(p[0]).toLowerCase()] ?? BigInt(0)).toString(16);
            case "eth_call": {
              const { to, data } = p[0] as { to: string; data: string };
              const token = to.toLowerCase();
              if (token === NBR) return "0x"; // no contract
              if (data.startsWith("0x70a08231")) {
                const owner = "0x" + data.slice(-40);
                return word(held[token]?.[owner] ?? BigInt(0));
              }
              if (data === "0x313ce567") return word(decimals[token] ?? BigInt(18));
              throw { code: -32000 };
            }
            default:
              throw { code: 4200 };
          }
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
          name: "Fake Wallet",
          icon: "data:,",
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
      };
    },
    [chainId, A, B, BLUE, NBR, EAT] as const,
  );
}

const calls = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __fake: { calls: { method: string; params?: unknown }[] } }).__fake
        .calls,
  );

async function connect(page: Page, path = "/account") {
  await page.goto(path, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: "Connect Fake Wallet" }).click();
  await page.keyboard.press("Escape");
}

test.describe("account page (fake wallet with scripted balances)", () => {
  test("before connecting it explains the limits, reads nothing, and has no CSP violations", async ({
    page,
  }) => {
    const problems: string[] = [];
    page.on("console", (m) => {
      if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(m.text());
    });
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    await installWallet(page);
    await page.goto("/account", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1, name: "Your balances" })).toBeVisible();
    await expect(page.getByText("This is not your full portfolio.")).toBeVisible();
    await expect(page.getByText(/only your ETH and the 20 tokens Bodycount lists/)).toBeVisible();
    await expect(page.getByText(/Connect a wallet with the button in the header/)).toBeVisible();
    expect(await calls(page)).toEqual([]);
    expect(problems).toEqual([]);
  });

  test("connected: ETH, held tokens with tax and warning tags, an honest summary, no USD", async ({
    page,
  }) => {
    await installWallet(page);
    await connect(page);
    await expect(page.getByText("1.5 ETH")).toBeVisible();
    const list = page.getByRole("list").filter({ hasText: "Happy Christmas" });
    await expect(list.getByRole("link", { name: /Happy Christmas/ })).toHaveAttribute(
      "href",
      `/token/${BLUE}`,
    );
    await expect(list.getByText("12.5")).toBeVisible();
    await expect(list.getByText("1,234.5")).toBeVisible();
    // tax (creator-set rate, as the fixture reports) and warning tags come with each held token
    await expect(list.getByText(/Buy 3% · Sell 4%/)).toBeVisible();
    await expect(page.getByText(/creator-set|set by the token's creator/).first()).toBeVisible();
    await expect(
      page.getByText(/Checked 7 tokens: 2 held, 4 not held, 1 could not be read\./),
    ).toBeVisible();
    await expect(page.getByText(/Could not be read \(not shown as zero\): NBR\./)).toBeVisible();
    // a zero-balance token and the unreadable one are NOT listed as holdings
    await expect(list.getByText("TEMU")).toHaveCount(0);
    await expect(list.getByText("NBR")).toHaveCount(0);
    // the only mention of USD is the disclosure that none is shown
    const text = (await page.locator("main").innerText()).replace("No USD values are shown.", "");
    expect(text).not.toMatch(/\$|USD/);
  });

  test("only allowlisted methods are sent, and eth_call is only ever balanceOf(owner) or decimals()", async ({
    page,
  }) => {
    await installWallet(page);
    await connect(page);
    await expect(page.getByText("1.5 ETH")).toBeVisible();
    const sent = await calls(page);
    const allowed = ["eth_requestAccounts", "eth_chainId", "eth_getBalance", "eth_call"];
    for (const c of sent) expect(allowed).toContain(c.method);
    for (const c of sent.filter((c) => c.method === "eth_call")) {
      const [{ data }, block] = c.params as [{ data: string }, string];
      expect(block).toBe("latest");
      expect(data === "0x313ce567" || /^0x70a08231[0-9a-f]{64}$/.test(data)).toBe(true);
    }
    // decimals only for the two held tokens; the chain re-read comes last
    expect(
      sent.filter((c) => (c.params as [{ data?: string }])?.[0]?.data === "0x313ce567"),
    ).toHaveLength(2);
    expect(sent.at(-1)?.method).toBe("eth_chainId");
  });

  test("switching account in the wallet replaces the balances; the old ones never show for the new account", async ({
    page,
  }) => {
    await installWallet(page);
    await connect(page);
    await expect(page.getByText("1.5 ETH")).toBeVisible();
    await page.evaluate(
      (b) =>
        (window as unknown as { __fake: { emit: (e: string, v: unknown) => void } }).__fake.emit(
          "accountsChanged",
          [b],
        ),
      B,
    );
    await expect(page.getByText("7 ETH")).toBeVisible();
    await expect(page.getByText("1.5 ETH")).toHaveCount(0);
    await expect(page.getByText("1,234.5")).toHaveCount(0); // only A held EAT
    await expect(page.getByText(/Checked 7 tokens: 1 held/)).toBeVisible();
  });

  test("leaving Base hides balances and reads nothing; switching back reads again", async ({
    page,
  }) => {
    await installWallet(page, "0x1");
    await connect(page);
    await expect(page.getByText(/another network \(chain 1\)/)).toBeVisible();
    expect((await calls(page)).map((c) => c.method)).not.toContain("eth_getBalance");
    await page.getByRole("button", { name: "Switch to Base" }).first().click();
    await expect(page.getByText("1.5 ETH")).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as { __fake: { emit: (e: string, v: unknown) => void } }).__fake.emit(
        "chainChanged",
        "0x1",
      ),
    );
    await expect(page.getByText("1.5 ETH")).toHaveCount(0);
    await expect(page.getByText(/another network/)).toBeVisible();
  });

  test("the token page shows 'Your balance' for the viewed token: held, zero, and unreadable are different", async ({
    page,
  }) => {
    await installWallet(page);
    await connect(page, `/token/${BLUE}`);
    // The swap card shows the same balance too, so these checks look inside "Your balance".
    const yours = page.getByRole("region", { name: "Your balance" });
    await expect(yours.getByText("12.5 BLUE")).toBeVisible();
    await expect(
      yours.getByText(/Bodycount cannot verify it\. No USD value is shown\./),
    ).toBeVisible();
    // Read-only calls only: this token's balanceOf + decimals for "Your balance" and again for the
    // swap card's sell balance and MAX, plus one ETH balance read for the swap card's buy side.
    const sent = await calls(page);
    const allowed = ["eth_requestAccounts", "eth_chainId", "eth_getBalance", "eth_call"];
    for (const c of sent) expect(allowed).toContain(c.method);
    expect(sent.filter((c) => c.method === "eth_getBalance")).toHaveLength(1);
    const tokenReads = sent.filter((c) => c.method === "eth_call");
    expect(tokenReads).toHaveLength(4);
    for (const c of tokenReads) {
      const [{ to, data }] = c.params as [{ to: string; data: string }];
      expect(to.toLowerCase()).toBe(BLUE);
      expect(data === "0x313ce567" || /^0x70a08231[0-9a-f]{64}$/.test(data)).toBe(true);
    }
    expect(
      tokenReads.filter((c) => (c.params as [{ data: string }])[0].data === "0x313ce567"),
    ).toHaveLength(2);
    await page.goto(`/token/${TE}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await page.getByRole("button", { name: "Connect Fake Wallet" }).click();
    await expect(yours.getByText("0 TE")).toBeVisible();
    await page.goto(`/token/${NBR}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await page.getByRole("button", { name: "Connect Fake Wallet" }).click();
    await expect(
      yours.getByText(/Could not be read from your wallet\. This is not a zero balance\./),
    ).toBeVisible();
    await expect(page.getByText(/^0 NBR/)).toHaveCount(0);
  });

  test("the account link is in the header, and the page refuses query parameters", async ({
    page,
  }) => {
    await installWallet(page);
    await page.goto("/", { waitUntil: "networkidle" });
    await page.getByRole("link", { name: "Account" }).click();
    await expect(page).toHaveURL(/\/account$/);
    await page.goto("/account?x=1", { waitUntil: "networkidle" });
    await expect(page.getByText("That page address is not valid")).toBeVisible();
  });

  test("nothing about the wallet is stored or sent to the server", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (r) => requests.push(r.url() + (r.postData() ?? "")));
    await installWallet(page);
    await connect(page);
    await expect(page.getByText("1.5 ETH")).toBeVisible();
    expect(requests.filter((u) => u.toLowerCase().includes(A))).toEqual([]);
    const stored = await page.evaluate(() => ({
      l: Object.keys(localStorage).length,
      s: Object.keys(sessionStorage).length,
      c: document.cookie,
    }));
    expect(stored).toEqual({ l: 0, s: 0, c: "" });
  });

  test("on a phone the connected account page fits the screen", async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: { "x-real-ip": "198.18.1.250" },
    });
    const page = await context.newPage();
    await installWallet(page);
    await connect(page);
    await expect(page.getByText("1.5 ETH")).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await context.close();
  });
});
