import { afterEach, describe, expect, it } from "vitest";
import {
  ACCOUNT,
  OTHER_ACCOUNT,
  announce,
  createFakeWallet,
  uuid,
  type FakeWalletOptions,
} from "../../../tests/fake-wallet";
import { BuySendError, createWalletController, type WalletController } from "./controller";
import type { WalletWindow } from "./discovery";

/** Phase 4.5b PR A: the one buy send, through the controller, on a local fork only. */
const FORK = BigInt(31337);
const FORK_HEX = "0x7a69";
const ROUTER = "0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40";
const TX = { to: ROUTER, value: BigInt(10) ** BigInt(16), data: `0x3593564c${"00".repeat(1120)}` };
const HASH = `0x${"cd".repeat(32)}`;

const controllers: WalletController[] = [];
afterEach(() => controllers.splice(0).forEach((c) => c.dispose()));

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

const sends = (w: ReturnType<typeof createFakeWallet>) =>
  w.calls.filter((c) => c.method === "eth_sendTransaction");

describe("beginBuy", () => {
  it("opens only on the expected fork chain, never for Base mainnet", async () => {
    const { controller } = await connected();
    expect(controller.beginBuy(FORK)).not.toBeNull();
    expect(controller.beginBuy(BigInt(8453))).toBeNull();
    expect(controller.beginBuy(BigInt(1))).toBeNull();
    expect(controller.beginBuy(BigInt(0))).toBeNull();
  });

  it("is null while the wallet is on Base", async () => {
    const { controller } = await connected({ chainId: "0x2105" });
    expect(controller.beginBuy(FORK)).toBeNull();
    expect(controller.beginBuy(BigInt(8453))).toBeNull();
  });

  it("re-reads the chain and account right before sending, then sends once from the account", async () => {
    const { wallet, controller } = await connected();
    const session = controller.beginBuy(FORK)!;
    expect(session.account).toBe(ACCOUNT.toLowerCase());
    wallet.calls.splice(0);
    await expect(session.send(TX)).resolves.toBe(HASH);
    expect(wallet.methods()).toEqual(["eth_chainId", "eth_accounts", "eth_sendTransaction"]);
    expect((sends(wallet)[0].params as [{ from: string; chainId: string }])[0]).toMatchObject({
      from: ACCOUNT.toLowerCase(),
      chainId: FORK_HEX,
    });
  });

  it("a session sends at most once", async () => {
    const { wallet, controller } = await connected();
    const session = controller.beginBuy(FORK)!;
    await session.send(TX);
    await expect(session.send(TX)).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(wallet)).toHaveLength(1);
  });

  it("aborts without sending when the wallet's chain changed under it", async () => {
    const { wallet, controller } = await connected();
    const session = controller.beginBuy(FORK)!;
    wallet.state.chainId = "0x2105"; // the wallet moved, no event yet
    await expect(session.send(TX)).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(wallet)).toEqual([]);
  });

  it("aborts without sending when the wallet's account changed under it", async () => {
    const { wallet, controller } = await connected();
    const session = controller.beginBuy(FORK)!;
    wallet.state.accounts = [OTHER_ACCOUNT];
    await expect(session.send(TX)).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(wallet)).toEqual([]);
  });

  it("is stale after a chainChanged or accountsChanged event", async () => {
    const a = await connected();
    const s1 = a.controller.beginBuy(FORK)!;
    a.wallet.emit("chainChanged", FORK_HEX);
    expect(s1.isCurrent()).toBe(false);
    await expect(s1.send(TX)).rejects.toMatchObject({ kind: "aborted" });
    const s2 = a.controller.beginBuy(FORK)!;
    a.wallet.emit("accountsChanged", [OTHER_ACCOUNT]);
    await expect(s2.send(TX)).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(a.wallet)).toEqual([]);
  });

  it("a transaction that fails the wallet module's checks is aborted, not sent", async () => {
    const { wallet, controller } = await connected();
    const session = controller.beginBuy(FORK)!;
    await expect(session.send({ ...TX, to: OTHER_ACCOUNT })).rejects.toMatchObject({
      kind: "aborted",
    });
    expect(sends(wallet)).toEqual([]);
  });

  it("a rejection in the wallet is `rejected`; any other failure after asking is `unknown`", async () => {
    const r = await connected({ reject: { eth_sendTransaction: { code: 4001 } } });
    const e1 = await r.controller
      .beginBuy(FORK)!
      .send(TX)
      .catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(BuySendError);
    expect(e1).toMatchObject({ kind: "rejected" });

    const u = await connected({ reject: { eth_sendTransaction: { code: -32603 } } });
    await expect(u.controller.beginBuy(FORK)!.send(TX)).rejects.toMatchObject({ kind: "unknown" });

    const bad = await connected({
      respond: (m) => (m === "eth_sendTransaction" ? "0x12" : undefined),
    });
    await expect(bad.controller.beginBuy(FORK)!.send(TX)).rejects.toMatchObject({
      kind: "unknown",
    });
    // Never retried.
    expect(sends(u.wallet)).toHaveLength(1);
    expect(sends(bad.wallet)).toHaveLength(1);
  });
});

describe("beginMainnetBuy (owner decision 2026-12-16: Base mainnet, only when the server allows it)", () => {
  it("opens only while the wallet is on Base mainnet", async () => {
    const onFork = await connected();
    expect(onFork.controller.beginMainnetBuy()).toBeNull();
    const onOther = await connected({ chainId: "0x1" });
    expect(onOther.controller.beginMainnetBuy()).toBeNull();
    const onBase = await connected({ chainId: "0x2105" });
    const session = onBase.controller.beginMainnetBuy()!;
    expect(session).not.toBeNull();
    expect(session.network).toBe("base");
    expect(session.chainId).toBe(BigInt(8453));
    // The fork session stays refused on Base.
    expect(onBase.controller.beginBuy(BigInt(8453))).toBeNull();
  });

  it("re-reads the chain and account, then sends once on chain 0x2105", async () => {
    const { wallet, controller } = await connected({ chainId: "0x2105" });
    const session = controller.beginMainnetBuy()!;
    wallet.calls.splice(0);
    await expect(session.send(TX)).resolves.toBe(HASH);
    expect(wallet.methods()).toEqual(["eth_chainId", "eth_accounts", "eth_sendTransaction"]);
    expect((sends(wallet)[0].params as [{ chainId: string }])[0].chainId).toBe("0x2105");
    await expect(session.send(TX)).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(wallet)).toHaveLength(1);
  });

  it("aborts without sending when the wallet left Base, and still refuses an unverified target", async () => {
    const moved = await connected({ chainId: "0x2105" });
    const s1 = moved.controller.beginMainnetBuy()!;
    moved.wallet.state.chainId = FORK_HEX;
    await expect(s1.send(TX)).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(moved.wallet)).toEqual([]);

    const other = await connected({ chainId: "0x2105" });
    await expect(
      other.controller.beginMainnetBuy()!.send({ ...TX, to: OTHER_ACCOUNT }),
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(sends(other.wallet)).toEqual([]);
  });
});
