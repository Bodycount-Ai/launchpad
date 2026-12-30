import { writeFileSync, mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";

/**
 * The whole one-click launch, and a fee claim, on a LOCAL FORK of Base (anvil, chain id 31337).
 *
 * What is real here: the app (next dev in fork mode), Clanker's live launch API (it builds the
 * launch transaction), Base's contracts and state as copied by the fork, the browser, the CSP and
 * every check in the app. What is not: the wallet. A test wallet is injected (EIP-6963) and
 * forwards each request to the fork, where anvil signs for an impersonated throwaway address.
 * Nothing is sent to Base: the fork listens on 127.0.0.1 only and has its own chain id, so a
 * transaction made for it is not valid on Base. See .github/workflows/fork-launch.yml.
 */

const FORK = process.env.FORK_RPC ?? "http://127.0.0.1:8545";
const FORK_CHAIN = "0x7a69"; // 31337
const ESCROW = "0x5dd237d1f716c65426ccd2fae82b95109825fa61";
const FACTORY = "0x572e88d3cd7f23e4241eb6cedd96667271bf09a0";
const factoryAbi = parseAbi([
  "function isLaunchToken(address token) view returns (bool)",
  "function creatorRights(address token) view returns ((address originalCreator, address currentCreator, address pendingCreator, address creatorFeeRecipient, bytes32 poolId, bool metadataEditable) rights)",
]);
const HOOK = "0x5e320ea6278107968c119942e57d876c5f922acc";
const hookAbi = parseAbi([
  "function poolConfig(bytes32 poolId) view returns (bool initialized, bool tokenIsCurrency0, address token, address quoteToken, address currentCreator, address creatorFeeRecipient, (uint32 protocolTaxShare, uint32 minimumProtocolFeeRate, uint32 maximumProtocolFeeRate, address protocolFeeRecipient) protocolFeeConfiguration, (uint32 startTotalFeeRate, uint32 windowSeconds) antiSnipeConfiguration, uint48 launchTime, bool antiSnipeEnabled, address integratorFeeRecipient, address dividend, (uint32 buyTaxRate, uint32 sellTaxRate, uint32 creatorAllocationShare, uint32 burnAllocationShare, uint32 dividendAllocationShare, uint32 integratorAllocationShare, uint256 minimumDividendHolding) taxConfiguration)",
  "function effectiveFeeRates(bytes32 poolId, bool isBuy) view returns ((uint256 quoteRate, uint256 burnRate, uint256 protocolRate, uint256 creatorRate, uint256 dividendRate, uint256 integratorRate, uint256 surchargeRate) rate, bool exactOutputRestricted)",
]);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const RATE_SCALE = BigInt("1000000000000000000000000");
// Bodycount's platform fee: PLATFORM_FEE_RECIPIENT and PLATFORM_FEE_SHARE_PERCENT in
// src/lib/launch/pinned.ts (the launch test checks the app reports the same).
const PLATFORM = "0xd3c3c1807ef8485f9e2f1f36f6f3e97a029ef6c0";
const SHARE_SCALE_PER_PERCENT = 1_000_000;
const BUY_WEI = BigInt("50000000000000000"); // the 0.05 ETH preset
const ZERO_WORD = "0".repeat(64);
const results: Record<string, unknown> = { startedAt: new Date().toISOString() };

test.describe.configure({ mode: "serial" });

async function rpc<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(FORK, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: T; error?: { message: string } };
  if (json.error) throw new Error(`${method}: ${json.error.message}`);
  return json.result as T;
}

function randomAddress(): `0x${string}` {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return `0x${Buffer.from(bytes).toString("hex")}`;
}

async function fund(address: string) {
  await rpc("anvil_setBalance", [address, "0xde0b6b3a7640000"]); // 1 ETH, on the fork only
  await rpc("anvil_impersonateAccount", [address]);
}

const word = (addr: string) => addr.toLowerCase().replace(/^0x/, "").padStart(64, "0");

async function owedEth(recipient: string): Promise<bigint> {
  // owed(address recipient, address currency) with currency = ETH (zero address)
  const data = `0x28079e4a${word(recipient)}${ZERO_WORD}`;
  return BigInt(await rpc<string>("eth_call", [{ to: ESCROW, data }, "latest"]));
}

async function balance(address: string): Promise<bigint> {
  return BigInt(await rpc<string>("eth_getBalance", [address, "latest"]));
}

async function tokenBalance(tokenAddr: string, holder: string): Promise<bigint> {
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [holder as `0x${string}`],
  });
  const out = await rpc<`0x${string}`>("eth_call", [{ to: tokenAddr, data }, "latest"]);
  return decodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", data: out });
}

/** Gas paid for the account's most recent transaction, found in the last 60 blocks. */
async function lastTxGasCost(from: string): Promise<bigint> {
  const head = BigInt(await rpc<string>("eth_blockNumber", []));
  for (let n = head; n > head - BigInt(60) && n >= BigInt(0); n--) {
    const block = await rpc<{ transactions: { hash: string; from: string }[] }>(
      "eth_getBlockByNumber",
      [`0x${n.toString(16)}`, true],
    );
    const tx = block.transactions.find((t) => t.from.toLowerCase() === from.toLowerCase());
    if (tx) {
      const r = await rpc<{ gasUsed: string; effectiveGasPrice: string }>(
        "eth_getTransactionReceipt",
        [tx.hash],
      );
      return BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice);
    }
  }
  throw new Error("no transaction from the account");
}

async function receipt(hash: string) {
  for (let i = 0; i < 60; i++) {
    const r = await rpc<{ status: string } | null>("eth_getTransactionReceipt", [hash]);
    if (r) return r;
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  throw new Error(`no receipt for ${hash}`);
}

/** A test wallet that forwards every request to the fork as `account`. */
async function installForkWallet(page: Page, account: string, sent: string[]) {
  await page.exposeFunction("__forkRpc", async (method: string, params: unknown[]) => {
    if (method === "eth_sendTransaction") sent.push(JSON.stringify(params));
    return rpc(method, params ?? []);
  });
  await page.addInitScript(
    ({ account, chain }) => {
      const w = window as unknown as {
        __forkRpc: (m: string, p: unknown[]) => Promise<unknown>;
      };
      const provider = {
        async request(args: { method: string; params?: unknown[] }) {
          switch (args.method) {
            case "eth_requestAccounts":
            case "eth_accounts":
              return [account];
            case "eth_chainId":
              return chain;
            case "wallet_switchEthereumChain": {
              const want = (args.params as { chainId: string }[])[0].chainId;
              if (want.toLowerCase() === chain) return null;
              throw { code: 4902, message: "This test wallet only knows the fork." };
            }
            default:
              return w.__forkRpc(args.method, args.params ?? []);
          }
        },
        on() {},
        removeListener() {},
      };
      const detail = Object.freeze({
        info: Object.freeze({
          uuid: "6f1f7b1e-3c6e-4f5e-9a0a-0f0f0f0f0f0f",
          name: "Fork Wallet",
          icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
          rdns: "test.fork.wallet",
        }),
        provider,
      });
      const announce = () =>
        window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
      window.addEventListener("eip6963:requestProvider", announce);
      announce();
    },
    { account, chain: FORK_CHAIN },
  );
}

async function connect(page: Page) {
  await page.getByRole("button", { name: "Connect wallet" }).first().click();
  await page.getByRole("button", { name: "Connect Fork Wallet" }).click();
}

const creator = randomAddress();
let token: `0x${string}` | null = null;

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ "x-real-ip": "203.0.113.7" });
});

test.afterAll(() => {
  mkdirSync("test-results", { recursive: true });
  writeFileSync("test-results/fork-launch.json", JSON.stringify(results, null, 2));
});

test("one-click launch: draft → Clanker prepares → app verifies → wallet sends → token is live", async ({
  page,
}) => {
  test.setTimeout(240_000);
  expect(await rpc<string>("eth_chainId")).toBe(FORK_CHAIN);
  await fund(creator);
  results.creator = creator;
  const sent: string[] = [];
  await installForkWallet(page, creator, sent);

  await page.goto("/launch", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /write it myself/i }).click();
  const stamp = Date.now().toString(36).slice(-4).toUpperCase();
  const name = `Fork Test Rot ${stamp}`;
  const symbol = `FRK${stamp}`;
  await page.locator("#name").fill(name);
  await page.locator("#symbol").fill(symbol);
  await page.locator("#description").fill("A launch on a local test fork. Not on Base.");
  await connect(page);

  const prepared = page.waitForResponse((r) => r.url().includes("/api/launch/prepare"), {
    timeout: 90_000,
  });
  await page.getByRole("button", { name: "Review launch" }).click();
  const prep = await prepared;
  const body = (await prep.json()) as {
    data?: { expectedAddress: string; call: { to: string; value: string }; verified: unknown };
    error?: string;
    detail?: string;
  };
  results.prepare = { status: prep.status(), error: body.error, detail: body.detail };
  expect(prep.status(), `Clanker prepare answered ${body.error} ${body.detail ?? ""}`).toBe(200);
  const launch = body.data!;
  results.prepared = {
    to: launch.call.to,
    valueWei: BigInt(launch.call.value).toString(),
    expectedAddress: launch.expectedAddress,
    verified: launch.verified,
  };
  expect(launch.verified).toMatchObject({
    creatorSharePercent: 80,
    platformFeePercent: 20,
    platformFeeRecipient: PLATFORM,
  });

  const go = page.getByRole("button", { name: new RegExp(`^Launch \\$${symbol}`) });
  await expect(go).toBeVisible({ timeout: 30_000 });
  await go.click();
  await expect(page.getByText(new RegExp(`\\$${symbol} is live`))).toBeVisible({
    timeout: 120_000,
  });
  expect(sent).toHaveLength(1); // exactly one transaction, never resent

  const href = await page.getByRole("link", { name: "Open the token page" }).getAttribute("href");
  results.tokenLink = href;
  const match = href?.match(/\/token\/(0x[0-9a-f]{40})/i);
  expect(match, "the success state links to the new token's page").not.toBeNull();
  token = match![1].toLowerCase() as `0x${string}`;
  expect(token).toBe(launch.expectedAddress.toLowerCase());

  // On the fork's chain: the token exists with the reviewed name, symbol and 1B supply.
  const code = await rpc<string>("eth_getCode", [token, "latest"]);
  expect(code.length).toBeGreaterThan(2);
  const callStr = async (sel: string) => {
    const hex = await rpc<string>("eth_call", [{ to: token, data: sel }, "latest"]);
    const len = Number(BigInt(`0x${hex.slice(66, 130)}`));
    return Buffer.from(hex.slice(130, 130 + len * 2), "hex").toString("utf8");
  };
  expect(await callStr("0x06fdde03")).toBe(name);
  expect(await callStr("0x95d89b41")).toBe(symbol);
  const supply = BigInt(
    await rpc<string>("eth_call", [{ to: token, data: "0x18160ddd" }, "latest"]),
  );
  expect(supply).toBe(BigInt("1000000000000000000000000000"));
  results.launch = { token, name, symbol, supply: supply.toString(), passed: true };
});

test("creator fees: a buy on the fork pays the creator, and the claim moves it to their wallet", async ({
  page,
  request,
}) => {
  test.setTimeout(900_000);
  test.skip(token === null, "the launch test did not finish");

  // What the factory says about the new token, straight from the fork.
  const read = async (functionName: "isLaunchToken" | "creatorRights") => {
    const data = encodeFunctionData({ abi: factoryAbi, functionName, args: [token!] });
    const out = await rpc<`0x${string}`>("eth_call", [{ to: FACTORY, data }, "latest"]);
    return decodeFunctionResult({ abi: factoryAbi, functionName, data: out });
  };
  results.factoryView = JSON.parse(
    JSON.stringify(
      { isLaunchToken: await read("isLaunchToken"), creatorRights: await read("creatorRights") },
      (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    ),
  );

  const rights = (await read("creatorRights")) as { poolId: `0x${string}` };

  // Clanker's anti-snipe fee: a high surcharge that falls to zero over a window after launch. The
  // app refuses to buy while it is active (policy: no surcharge), so wait it out in real time.
  const cfgData = encodeFunctionData({
    abi: hookAbi,
    functionName: "poolConfig",
    args: [rights.poolId],
  });
  const cfg = decodeFunctionResult({
    abi: hookAbi,
    functionName: "poolConfig",
    data: await rpc<`0x${string}`>("eth_call", [{ to: HOOK, data: cfgData }, "latest"]),
  });
  const [, , , , , , , antiSnipe, launchTime, antiSnipeEnabled, integratorFeeRecipient, , tax] =
    cfg;
  // Bodycount's platform fee as the hook stored it: the integrator recipient and both shares.
  results.platformFeeConfig = {
    integratorFeeRecipient,
    creatorAllocationShare: tax.creatorAllocationShare,
    integratorAllocationShare: tax.integratorAllocationShare,
  };
  expect(integratorFeeRecipient.toLowerCase()).toBe(PLATFORM);
  expect(tax.integratorAllocationShare).toBe(20 * SHARE_SCALE_PER_PERCENT);
  expect(tax.creatorAllocationShare).toBe(80 * SHARE_SCALE_PER_PERCENT);
  results.antiSnipe = {
    enabled: antiSnipeEnabled,
    startTotalFeeRate: antiSnipe.startTotalFeeRate,
    windowSeconds: antiSnipe.windowSeconds,
    launchTime: Number(launchTime),
  };
  // The fork's block clock drifts from real time under interval mining, and the app refuses a
  // chain more than 60 s behind or 30 s ahead of real time. So: wait in real time until the
  // window is over, set the next block to real time (forward only), then mine past the app's
  // 5-block read depth at one second a block. No time is skipped beyond real time.
  const windowEnd = Number(launchTime) + (antiSnipeEnabled ? antiSnipe.windowSeconds : 0) + 3;
  while (Math.floor(Date.now() / 1000) < windowEnd) {
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  const head = await rpc<{ timestamp: string }>("eth_getBlockByNumber", ["latest", false]);
  const wallNow = Math.floor(Date.now() / 1000);
  if (wallNow > Number(BigInt(head.timestamp))) {
    await rpc("evm_setNextBlockTimestamp", [wallNow]);
    await rpc("evm_mine", []);
  }
  await rpc("anvil_mine", ["0x6", "0x1"]);
  const pinned = await rpc<{ timestamp: string }>("eth_getBlockByNumber", ["latest", false]);
  results.clock = { wallNow, chainHead: Number(BigInt(pinned.timestamp)), windowEnd };

  const buyer = randomAddress();
  await fund(buyer);
  const before = await owedEth(creator);
  const platformBefore = await owedEth(PLATFORM);
  const res = await request.get(
    `/api/tokens/${token}/prepare-buy?amountIn=${BUY_WEI}&sender=${buyer}`,
  );
  const prepared = (await res.json()) as {
    data?: { status: string; transaction?: { to: string; value: string; data: string } };
    error?: string;
    reason?: string;
  };
  results.buyPrepare = {
    status: res.status(),
    answer: prepared.data?.status ?? prepared.error,
    reason: prepared.reason ?? (prepared.data as { reason?: string } | undefined)?.reason,
    data: { ...(prepared.data ?? {}), transaction: undefined },
  };
  expect(res.status()).toBe(200);
  expect(prepared.data?.status).toBe("prepared");
  const tx = prepared.data!.transaction!;
  expect(BigInt(tx.value)).toBe(BUY_WEI);

  // The hook's creator share of a buy, read from the fork right before the buy is sent.
  const ratesData = encodeFunctionData({
    abi: hookAbi,
    functionName: "effectiveFeeRates",
    args: [rights.poolId, true],
  });
  const [rates] = decodeFunctionResult({
    abi: hookAbi,
    functionName: "effectiveFeeRates",
    data: await rpc<`0x${string}`>("eth_call", [{ to: HOOK, data: ratesData }, "latest"]),
  });
  const tokensBefore = await tokenBalance(token!, buyer);
  const hash = await rpc<string>("eth_sendTransaction", [
    { from: buyer, to: tx.to, data: tx.data, value: `0x${BigInt(tx.value).toString(16)}` },
  ]);
  const buyReceipt = (await receipt(hash)) as { status: string; blockNumber?: string };
  expect(buyReceipt.status).toBe("0x1");
  const tokensGot = (await tokenBalance(token!, buyer)) - tokensBefore;
  const quoted = prepared.data as { minReceived?: string; quote?: { minReceived?: string } };
  const minReceived = BigInt(quoted.minReceived ?? quoted.quote?.minReceived ?? "0");
  results.buy = {
    hash,
    ethIn: BUY_WEI.toString(),
    tokensReceived: tokensGot.toString(),
    minReceived: minReceived.toString(),
  };
  expect(tokensGot, "the buyer received the token").toBeGreaterThan(BigInt(0));
  expect(tokensGot, "at least the prepared minimum").toBeGreaterThanOrEqual(minReceived);

  const owed = await owedEth(creator);
  const expectedFee = (BUY_WEI * rates.creatorRate) / RATE_SCALE;
  results.feesAfterBuy = {
    owedBefore: before.toString(),
    owedAfter: owed.toString(),
    creatorRate: rates.creatorRate.toString(),
    surchargeRate: rates.surchargeRate.toString(),
    expectedCreatorFeeWei: expectedFee.toString(),
  };
  expect(owed, "the buy put ETH in the fee escrow for the creator").toBeGreaterThan(before);
  const diff = owed - before - expectedFee;
  expect(
    diff >= BigInt(-2) && diff <= BigInt(2),
    "the creator's fee is the hook's creator rate times the ETH spent",
  ).toBe(true);

  // The platform fee: the integrator's escrow balance grew by the hook's integrator rate, and that
  // rate is a quarter of the creator's (20% against 80% of the tax left after Clanker's fee).
  const platformOwed = await owedEth(PLATFORM);
  const expectedPlatformFee = (BUY_WEI * rates.integratorRate) / RATE_SCALE;
  results.platformFeeAfterBuy = {
    owedBefore: platformBefore.toString(),
    owedAfter: platformOwed.toString(),
    integratorRate: rates.integratorRate.toString(),
    expectedPlatformFeeWei: expectedPlatformFee.toString(),
  };
  expect(rates.integratorRate, "the hook charges a platform fee").toBeGreaterThan(BigInt(0));
  const ratio = rates.creatorRate - rates.integratorRate * BigInt(4);
  expect(ratio >= BigInt(-4) && ratio <= BigInt(4), "creator 80%, platform 20%").toBe(true);
  expect(platformOwed, "the buy put ETH in the fee escrow for the platform").toBeGreaterThan(
    platformBefore,
  );
  const platformDiff = platformOwed - platformBefore - expectedPlatformFee;
  expect(
    platformDiff >= BigInt(-2) && platformDiff <= BigInt(2),
    "the platform's fee is the hook's integrator rate times the ETH spent",
  ).toBe(true);
  (results.platformFeeAfterBuy as Record<string, unknown>).passed = true;

  // The app reads fees 5 blocks behind the head; mine past that (1 s a block) so the creator
  // page sees the buy.
  await rpc("anvil_mine", ["0x6", "0x1"]);
  const apiRes = await request.get(`/api/creator/claimable?address=${creator}`);
  results.claimableApi = {
    creator,
    buyBlock: Number(BigInt(buyReceipt.blockNumber ?? "0x0")),
    head: Number(BigInt(await rpc<string>("eth_blockNumber", []))),
    status: apiRes.status(),
    body: await apiRes.json(),
  };

  const sent: string[] = [];
  await installForkWallet(page, creator, sent);
  await page.goto("/creator", { waitUntil: "networkidle" });
  await connect(page);
  const claim = page.getByRole("button", { name: /^Claim .* ETH$/ });
  try {
    await expect(claim).toBeVisible({ timeout: 60_000 });
  } catch (e) {
    results.creatorPage = (await page.locator("main").innerText()).slice(0, 1500);
    throw e;
  }
  const balanceBefore = await balance(creator);
  await claim.click();
  await expect(page.getByText(/^Claimed\./)).toBeVisible({ timeout: 120_000 });
  expect(sent).toHaveLength(1);
  expect(await owedEth(creator)).toBe(BigInt(0));
  const balanceAfter = await balance(creator);
  const gas = await lastTxGasCost(creator);
  results.claim = {
    claimedWei: owed.toString(),
    balanceChangeWei: (balanceAfter - balanceBefore).toString(),
    gasCostWei: gas.toString(),
  };
  // The wallet gained what was owed, less the claim's own gas. Base also charges an L1 data fee
  // that a fork's receipts do not report; it stays under 0.00001 ETH on the fork.
  const unexplained = owed - (balanceAfter - balanceBefore + gas);
  (results.claim as Record<string, unknown>).l1FeeWei = unexplained.toString();
  expect(unexplained >= BigInt(0) && unexplained < BigInt("10000000000000")).toBe(true);
  (results.claim as Record<string, unknown>).passed = true;
});
