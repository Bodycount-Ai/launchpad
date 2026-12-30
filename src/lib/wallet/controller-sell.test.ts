import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCOUNT,
  OTHER_ACCOUNT,
  announce,
  createFakeWallet,
  uuid,
  type FakeWalletOptions,
} from "../../../tests/fake-wallet";
import { createWalletController, type WalletController } from "./controller";
import type { WalletWindow } from "./discovery";

/** Phase 4.5b PR C: the sell session (two exact approvals and the sell), local fork only. */
const FORK = BigInt(31337);
const FORK_HEX = "0x7a69";
const ROUTER = "0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const TOKEN = "0x1111111111111111111111111111111111111111";
const HASH = `0x${"cd".repeat(32)}`;
const AMOUNT = BigInt(10) ** BigInt(21);
const w = (n: bigint) => n.toString(16).padStart(64, "0");
const aw = (a: string) => `${"0".repeat(24)}${a.slice(2).toLowerCase()}`;
const SELL_DATA = (() => {
  const words = Array.from({ length: 35 }, () => "0".repeat(64));
  words[19] = aw(TOKEN);
  words[24] = w(AMOUNT);
  words[30] = aw(TOKEN);
  words[31] = w(AMOUNT);
  return `0x3593564c${words.join("")}`;
})();

const controllers: WalletController[] = [];
afterEach(() => {
  controllers.splice(0).forEach((c) => c.dispose());
  vi.useRealTimers();
});

async function connected(options: FakeWalletOptions = {}) {
  const wallet = createFakeWallet({
    chainId: FORK_HEX,
    respond: (m) => (m === "eth_sendTransaction" ? HASH : undefined),
    ...options,
  });
  const controller = createWalletController(window as unknown as WalletWindow);
  controllers.push(controller);
  controller.start();
  const id = uuid();
  announce(window, wallet.provider, { uuid: id, name: "Test Wallet" });
  await controller.connect(id);
  return { wallet, controller };
}

const sends = (wallet: ReturnType<typeof createFakeWallet>) =>
  wallet.calls.filter((c) => c.method === "eth_sendTransaction");
const sent = (wallet: ReturnType<typeof createFakeWallet>) =>
  (sends(wallet)[0].params as [{ to: string; data: string; from: string; value: string }])[0];

describe("beginSell", () => {
  it("opens only on the expected fork chain, never for Base mainnet", async () => {
    const { controller } = await connected();
    expect(controller.beginSell(FORK)).not.toBeNull();
    expect(controller.beginSell(BigInt(8453))).toBeNull();
    expect(controller.beginSell(BigInt(0))).toBeNull();
    const onBase = await connected({ chainId: "0x2105" });
    expect(onBase.controller.beginSell(FORK)).toBeNull();
  });

  it("sends the exact token approval to the token, from the account", async () => {
    const { wallet, controller } = await connected();
    const session = controller.beginSell(FORK)!;
    wallet.calls.splice(0);
    await expect(session.approveToken({ token: TOKEN, amount: AMOUNT })).resolves.toBe(HASH);
    expect(wallet.methods()).toEqual(["eth_chainId", "eth_accounts", "eth_sendTransaction"]);
    expect(sent(wallet)).toMatchObject({
      from: ACCOUNT.toLowerCase(),
      to: TOKEN,
      value: "0x0",
      data: `0x095ea7b3${aw(PERMIT2)}${w(AMOUNT)}`,
    });
  });

  it("sends the Permit2 approval with an expiry checked against this device's clock", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ["Date"] });
    const { wallet, controller } = await connected();
    await controller
      .beginSell(FORK)!
      .approvePermit2({ token: TOKEN, amount: AMOUNT, expiration: 1_800_001_800 });
    expect(sent(wallet).to).toBe(PERMIT2);
    // An expiry two hours away is refused before the wallet is asked.
    const late = await connected();
    await expect(
      late.controller
        .beginSell(FORK)!
        .approvePermit2({ token: TOKEN, amount: AMOUNT, expiration: 1_800_007_200 }),
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(late.wallet)).toEqual([]);
  });

  it("sends the verified sell with value zero", async () => {
    const { wallet, controller } = await connected();
    await controller.beginSell(FORK)!.sell({ to: ROUTER, token: TOKEN, data: SELL_DATA });
    expect(sent(wallet)).toMatchObject({ to: ROUTER, value: "0x0", data: SELL_DATA });
  });

  it("a session sends at most once, whichever step it was", async () => {
    const { wallet, controller } = await connected();
    const session = controller.beginSell(FORK)!;
    await session.approveToken({ token: TOKEN, amount: AMOUNT });
    await expect(session.sell({ to: ROUTER, token: TOKEN, data: SELL_DATA })).rejects.toMatchObject(
      { kind: "aborted" },
    );
    expect(sends(wallet)).toHaveLength(1);
  });

  it("aborts without sending when the chain or the account changed under it", async () => {
    const a = await connected();
    const s1 = a.controller.beginSell(FORK)!;
    a.wallet.state.chainId = "0x2105";
    await expect(s1.sell({ to: ROUTER, token: TOKEN, data: SELL_DATA })).rejects.toMatchObject({
      kind: "aborted",
    });
    const b = await connected();
    const s2 = b.controller.beginSell(FORK)!;
    b.wallet.state.accounts = [OTHER_ACCOUNT];
    await expect(s2.approveToken({ token: TOKEN, amount: AMOUNT })).rejects.toMatchObject({
      kind: "aborted",
    });
    expect(sends(a.wallet)).toEqual([]);
    expect(sends(b.wallet)).toEqual([]);
  });

  it("an unlimited approval or a mangled sell is aborted, not sent", async () => {
    const { wallet, controller } = await connected();
    await expect(
      controller
        .beginSell(FORK)!
        .approveToken({ token: TOKEN, amount: (BigInt(1) << BigInt(256)) - BigInt(1) }),
    ).rejects.toMatchObject({ kind: "aborted" });
    await expect(
      controller.beginSell(FORK)!.sell({ to: TOKEN, token: TOKEN, data: SELL_DATA }),
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(wallet)).toEqual([]);
  });

  it("a rejection is `rejected`; any other failure after asking is `unknown`, never retried", async () => {
    const r = await connected({ reject: { eth_sendTransaction: { code: 4001 } } });
    await expect(
      r.controller.beginSell(FORK)!.approveToken({ token: TOKEN, amount: AMOUNT }),
    ).rejects.toMatchObject({ kind: "rejected" });
    const u = await connected({ reject: { eth_sendTransaction: { code: -32603 } } });
    await expect(
      u.controller.beginSell(FORK)!.sell({ to: ROUTER, token: TOKEN, data: SELL_DATA }),
    ).rejects.toMatchObject({ kind: "unknown" });
    expect(sends(u.wallet)).toHaveLength(1);
  });
});

describe("beginSell: revoking the sell approvals (PR #33 review, M-2)", () => {
  it("revokes the token approval to Permit2 with approve(Permit2, 0), from the account", async () => {
    const { wallet, controller } = await connected();
    const session = controller.beginSell(FORK)!;
    wallet.calls.splice(0);
    await expect(session.revokeToken({ token: TOKEN })).resolves.toBe(HASH);
    expect(wallet.methods()).toEqual(["eth_chainId", "eth_accounts", "eth_sendTransaction"]);
    expect(sent(wallet)).toMatchObject({
      from: ACCOUNT.toLowerCase(),
      to: TOKEN,
      value: "0x0",
      data: `0x095ea7b3${aw(PERMIT2)}${w(BigInt(0))}`,
    });
  });

  it("revokes the Permit2 approval of the router with amount 0 and expiration 0", async () => {
    const { wallet, controller } = await connected();
    await controller.beginSell(FORK)!.revokePermit2({ token: TOKEN });
    expect(sent(wallet)).toMatchObject({
      to: PERMIT2,
      value: "0x0",
      data: `0x87517c45${aw(TOKEN)}${aw(ROUTER)}${w(BigInt(0))}${w(BigInt(0))}`,
    });
  });

  it("a revocation uses the session's one send, and never opens for Base mainnet", async () => {
    const { wallet, controller } = await connected();
    expect(controller.beginSell(BigInt(8453))).toBeNull();
    const session = controller.beginSell(FORK)!;
    await session.revokeToken({ token: TOKEN });
    await expect(session.revokePermit2({ token: TOKEN })).rejects.toMatchObject({
      kind: "aborted",
    });
    expect(sends(wallet)).toHaveLength(1);
  });

  it("refuses Permit2 or the router as the token before the wallet is asked", async () => {
    const { wallet, controller } = await connected();
    await expect(controller.beginSell(FORK)!.revokeToken({ token: PERMIT2 })).rejects.toMatchObject(
      { kind: "aborted" },
    );
    await expect(
      controller.beginSell(FORK)!.revokePermit2({ token: ROUTER }),
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(wallet)).toEqual([]);
  });
});

describe("beginMainnetSell (owner decision 2026-12-16: Base mainnet, only when the server allows it)", () => {
  it("opens only while the wallet is on Base mainnet; the fork session stays refused there", async () => {
    const onFork = await connected();
    expect(onFork.controller.beginMainnetSell()).toBeNull();
    const onBase = await connected({ chainId: "0x2105" });
    const session = onBase.controller.beginMainnetSell()!;
    expect(session.network).toBe("base");
    expect(session.chainId).toBe(BigInt(8453));
    expect(onBase.controller.beginSell(BigInt(8453))).toBeNull();
  });

  it("sends the exact approval on chain 0x2105, once", async () => {
    const { wallet, controller } = await connected({ chainId: "0x2105" });
    const session = controller.beginMainnetSell()!;
    await session.approveToken({ token: TOKEN, amount: AMOUNT });
    expect(sent(wallet)).toMatchObject({
      to: TOKEN,
      value: "0x0",
      data: `0x095ea7b3${aw(PERMIT2)}${w(AMOUNT)}`,
    });
    expect((sends(wallet)[0].params as [{ chainId: string }])[0].chainId).toBe("0x2105");
    await expect(session.sell({ to: ROUTER, token: TOKEN, data: SELL_DATA })).rejects.toMatchObject(
      { kind: "aborted" },
    );
    expect(sends(wallet)).toHaveLength(1);
  });

  it("still refuses unlimited approvals and a mangled sell on Base", async () => {
    const { wallet, controller } = await connected({ chainId: "0x2105" });
    await expect(
      controller
        .beginMainnetSell()!
        .approveToken({ token: TOKEN, amount: (BigInt(1) << BigInt(256)) - BigInt(1) }),
    ).rejects.toMatchObject({ kind: "aborted" });
    await expect(
      controller.beginMainnetSell()!.sell({ to: TOKEN, token: TOKEN, data: SELL_DATA }),
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(wallet)).toEqual([]);
  });
});
