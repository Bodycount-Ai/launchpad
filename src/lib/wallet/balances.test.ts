import { afterEach, describe, expect, it } from "vitest";
import {
  ACCOUNT,
  OTHER_ACCOUNT,
  announce,
  createFakeWallet,
  uuid,
  worldResponder,
  type FakeWalletOptions,
  type World,
} from "../../../tests/fake-wallet";
import { CONCURRENCY, MAX_TOKENS, loadBalances } from "./balances";
import {
  StaleReadError,
  createWalletController,
  type ReadSession,
  type WalletController,
} from "./controller";
import { WALLET_METHODS } from "./rpc";
import type { WalletWindow } from "./discovery";

const A = ACCOUNT.toLowerCase();
const T1 = "0x" + "a1".repeat(20);
const T2 = "0x" + "a2".repeat(20);
const T3 = "0x" + "a3".repeat(20);
const ONE_ETH = BigInt("1000000000000000000");

const controllers: WalletController[] = [];
afterEach(() => controllers.splice(0).forEach((c) => c.dispose()));

async function setup(world: World, options: FakeWalletOptions = {}) {
  const wallet = createFakeWallet({ respond: worldResponder(world), ...options });
  const controller = createWalletController(window as unknown as WalletWindow);
  controllers.push(controller);
  controller.start();
  const id = uuid();
  announce(window, wallet.provider, { uuid: id });
  await controller.connect(id);
  return { wallet, controller };
}

const world = (): World => ({
  eth: { [A]: ONE_ETH * BigInt(3) },
  tokens: {
    [T1]: { balances: { [A]: BigInt("2500000000000000000") }, decimals: BigInt(18) },
    [T2]: { balances: {}, decimals: BigInt(18) },
  },
});

describe("loadBalances", () => {
  it("reads ETH and tokens: held, not held, and a token without a contract is unreadable (not zero)", async () => {
    const { wallet, controller } = await setup(world());
    const outcome = await loadBalances(
      controller.beginRead()!,
      [T1, T2, T3],
      { includeEth: true },
      () => 123,
    );
    expect(outcome).toEqual({
      kind: "ok",
      data: {
        account: A,
        ethWei: ONE_ETH * BigInt(3),
        fetchedAt: 123,
        tokens: [
          { address: T1, status: "held", raw: BigInt("2500000000000000000"), decimals: 18 },
          { address: T2, status: "none" },
          { address: T3, status: "unreadable" },
        ],
      },
    });
    // decimals only for the held token, the chain id re-read last, nothing but allowlisted methods
    const methods = wallet.methods();
    expect(methods.filter((m) => m === "eth_getBalance")).toHaveLength(1);
    expect(
      wallet.calls.filter((c) => (c.params as { data?: string }[])?.[0]?.data === "0x313ce567"),
    ).toHaveLength(1);
    expect(methods.at(-1)).toBe("eth_chainId");
    for (const m of methods) expect(WALLET_METHODS as readonly string[]).toContain(m);
  });

  it("does not read ETH unless asked", async () => {
    const { wallet, controller } = await setup(world());
    await loadBalances(controller.beginRead()!, [T1], { includeEth: false });
    expect(wallet.methods()).not.toContain("eth_getBalance");
  });

  it.each([
    ["an error", { fail: { code: -32000 } }],
    ["a malformed answer", { balanceAnswer: "0x12" }],
    ["an empty answer", { balanceAnswer: "0x" }],
    ["a non-string answer", { balanceAnswer: 5 }],
    ["a null answer", { balanceAnswer: null }],
  ])("%s from a token is 'unreadable', never zero", async (_n, token) => {
    const w = world();
    w.tokens[T1] = { balances: { [A]: BigInt(5) }, ...token };
    const { controller } = await setup(w);
    const out = await loadBalances(controller.beginRead()!, [T1], { includeEth: false });
    expect(out.kind === "ok" && out.data.tokens).toEqual([{ address: T1, status: "unreadable" }]);
  });

  it("a held token whose decimals cannot be read is unreadable, not shown with a guessed scale", async () => {
    const w = world();
    w.tokens[T1].decimals = BigInt(255);
    const { controller } = await setup(w);
    const out = await loadBalances(controller.beginRead()!, [T1], { includeEth: false });
    expect(out.kind === "ok" && out.data.tokens[0]).toEqual({ address: T1, status: "unreadable" });
  });

  it("a failed ETH read is null, never 0 wei, and does not hide the tokens", async () => {
    const { controller } = await setup(world(), {
      reject: { eth_getBalance: { code: -32000 } },
    });
    const out = await loadBalances(controller.beginRead()!, [T1], { includeEth: true });
    expect(out.kind).toBe("ok");
    if (out.kind === "ok") {
      expect(out.data.ethWei).toBeNull();
      expect(out.data.tokens[0].status).toBe("held");
    }
  });

  it("a real zero ETH balance is 0n (distinct from unreadable)", async () => {
    const w = world();
    w.eth = {};
    const { controller } = await setup(w);
    const out = await loadBalances(controller.beginRead()!, [], { includeEth: true });
    expect(out.kind === "ok" && out.data.ethWei).toBe(BigInt(0));
  });

  it("deduplicates, drops invalid addresses, keeps order and caps the list", async () => {
    const { wallet, controller } = await setup(world());
    const many = Array.from(
      { length: 40 },
      (_, i) => "0x" + (i + 16).toString(16).padStart(2, "0").repeat(20),
    );
    const out = await loadBalances(
      controller.beginRead()!,
      [T1.toUpperCase().replace("0X", "0x"), T1, "nope", "0x123", T2, ...many],
      { includeEth: false },
    );
    expect(out.kind === "ok" && out.data.tokens.map((t) => t.address)).toEqual(
      [T1, T2, ...many].slice(0, MAX_TOKENS),
    );
    expect(
      wallet.calls.filter(
        (c) =>
          c.method === "eth_call" &&
          (c.params as { data: string }[])[0].data.startsWith("0x70a08231"),
      ),
    ).toHaveLength(MAX_TOKENS);
  });

  it("has at most CONCURRENCY requests in flight", async () => {
    const { controller } = await setup(world());
    let inFlight = 0;
    let max = 0;
    const session = controller.beginRead()!;
    const slow: ReadSession = {
      ...session,
      tokenBalance: async () => {
        inFlight++;
        max = Math.max(max, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return BigInt(0);
      },
    };
    const tokens = Array.from(
      { length: 20 },
      (_, i) => "0x" + (i + 16).toString(16).repeat(20).slice(0, 40),
    );
    await loadBalances(slow, tokens, { includeEth: false });
    expect(max).toBeLessThanOrEqual(CONCURRENCY);
    expect(max).toBeGreaterThan(1);
  });
});

describe("stale reads (account, network and connection changes)", () => {
  /** Start a read that stalls on the first token call, change the wallet, then let it finish. */
  async function overtaken(change: (s: Awaited<ReturnType<typeof setup>>) => void) {
    const s = await setup(world(), { hang: ["eth_call"] });
    const pending = loadBalances(s.controller.beginRead()!, [T1, T2], { includeEth: true });
    await new Promise((r) => setTimeout(r, 0));
    change(s);
    s.wallet.state.hang.clear();
    s.wallet.release();
    return { ...s, outcome: await pending };
  }

  it("an account change during the read reports nothing", async () => {
    const { outcome } = await overtaken(({ wallet }) =>
      wallet.emit("accountsChanged", [OTHER_ACCOUNT]),
    );
    expect(outcome).toEqual({ kind: "stale" });
  });
  it("a network change during the read reports nothing", async () => {
    const { outcome } = await overtaken(({ wallet }) => wallet.emit("chainChanged", "0x1"));
    expect(outcome).toEqual({ kind: "stale" });
  });
  it("switching away and back to Base still invalidates the read (it may have mixed chains)", async () => {
    const { outcome } = await overtaken(({ wallet }) => {
      wallet.emit("chainChanged", "0x1");
      wallet.emit("chainChanged", "0x2105");
    });
    expect(outcome).toEqual({ kind: "stale" });
  });
  it("a disconnect during the read reports nothing", async () => {
    const { outcome } = await overtaken(({ controller }) => controller.disconnect());
    expect(outcome).toEqual({ kind: "stale" });
  });
  it("stops issuing requests once overtaken", async () => {
    const s = await setup(world(), { hang: ["eth_call"] });
    const tokens = Array.from(
      { length: 20 },
      (_, i) => "0x" + (i + 16).toString(16).repeat(20).slice(0, 40),
    );
    const base = s.wallet.calls.length; // the connection's own requests
    const pending = loadBalances(s.controller.beginRead()!, tokens, { includeEth: false });
    await new Promise((r) => setTimeout(r, 0));
    const before = s.wallet.calls.length;
    s.wallet.emit("accountsChanged", [OTHER_ACCOUNT]);
    s.wallet.state.hang.clear();
    s.wallet.release();
    await pending;
    // only the calls already in flight (at most CONCURRENCY) were issued, and none after the change
    expect(before - base).toBeLessThanOrEqual(CONCURRENCY);
    expect(s.wallet.calls.length).toBe(before);
  });
  it("a wallet that changed chain WITHOUT an event is caught by the final chain check", async () => {
    const s = await setup(world());
    const session = s.controller.beginRead()!;
    s.wallet.state.chainId = "0x1"; // silently on another chain; no chainChanged emitted
    expect(await loadBalances(session, [T1], { includeEth: true })).toEqual({ kind: "stale" });
  });
  it("if the chain cannot be re-confirmed, nothing is trusted (unverified)", async () => {
    const s = await setup(world());
    s.wallet.state.reject.eth_chainId = { code: 4900 };
    expect(await loadBalances(s.controller.beginRead()!, [T1], { includeEth: true })).toEqual({
      kind: "unverified",
    });
  });
  it("a non-canonical re-read chain id is treated as not Base", async () => {
    const s = await setup(world());
    s.wallet.state.chainId = 8453;
    expect(await loadBalances(s.controller.beginRead()!, [T1], { includeEth: true })).toEqual({
      kind: "stale",
    });
  });
});

describe("beginRead", () => {
  it("is null unless connected on Base", async () => {
    const idle = createWalletController(window as unknown as WalletWindow);
    controllers.push(idle);
    expect(idle.beginRead()).toBeNull();
    const other = await setup(world(), { chainId: "0x1" });
    expect(other.controller.beginRead()).toBeNull();
    const unknown = await setup(world(), { chainId: "bogus" });
    expect(unknown.controller.beginRead()).toBeNull();
  });
  it("a session is bound to its account: every method throws StaleReadError after a change, without touching the provider", async () => {
    const { wallet, controller } = await setup(world());
    const session = controller.beginRead()!;
    expect(session.account).toBe(A);
    expect(session.isCurrent()).toBe(true);
    wallet.emit("accountsChanged", [OTHER_ACCOUNT]);
    expect(session.isCurrent()).toBe(false);
    const before = wallet.calls.length;
    await expect(session.ethBalance()).rejects.toBeInstanceOf(StaleReadError);
    await expect(session.tokenBalance(T1)).rejects.toBeInstanceOf(StaleReadError);
    await expect(session.tokenDecimals(T1)).rejects.toBeInstanceOf(StaleReadError);
    await expect(session.stillOnBase()).rejects.toBeInstanceOf(StaleReadError);
    expect(wallet.calls.length).toBe(before);
  });
  it("a new session after the change reads the NEW account", async () => {
    const w = world();
    w.eth[OTHER_ACCOUNT] = BigInt(7);
    const { wallet, controller } = await setup(w);
    wallet.emit("accountsChanged", [OTHER_ACCOUNT]);
    const out = await loadBalances(controller.beginRead()!, [], { includeEth: true });
    expect(out.kind === "ok" && [out.data.account, out.data.ethWei]).toEqual([
      OTHER_ACCOUNT,
      BigInt(7),
    ]);
  });
  it("never hands out the provider", async () => {
    const { controller } = await setup(world());
    const session = controller.beginRead()!;
    expect(Object.keys(session).sort()).toEqual([
      "account",
      "ethBalance",
      "isCurrent",
      "stillOnBase",
      "tokenBalance",
      "tokenDecimals",
    ]);
  });
});
