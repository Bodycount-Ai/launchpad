import { afterEach, describe, expect, it } from "vitest";
import {
  ACCOUNT,
  OTHER_ACCOUNT,
  announce,
  createFakeWallet,
  uuid,
  type FakeWalletOptions,
} from "../../../tests/fake-wallet";
import { NOTICE_TEXT, createWalletController, type WalletController } from "./controller";
import { WALLET_METHODS } from "./rpc";
import type { WalletWindow } from "./discovery";

const controllers: WalletController[] = [];
const wins: WalletWindow[] = [];

/** A started controller with one announced wallet. */
function setup(options: FakeWalletOptions = {}, extra: Partial<WalletWindow> = {}) {
  const wallet = createFakeWallet(options);
  const win = Object.assign(window, extra) as unknown as WalletWindow;
  wins.push(win);
  const controller = createWalletController(win);
  controllers.push(controller);
  controller.start();
  const id = uuid();
  announce(window, wallet.provider, { uuid: id, name: "Test Wallet" });
  return { wallet, controller, id, snap: () => controller.getSnapshot() };
}

afterEach(() => {
  controllers.splice(0).forEach((c) => c.dispose());
  delete (window as { ethereum?: unknown }).ethereum;
});

describe("discovery in the controller", () => {
  it("lists announced wallets (name and rdns only) and none before start", () => {
    const c = createWalletController(window as unknown as WalletWindow);
    controllers.push(c);
    expect(c.getSnapshot().wallets).toEqual([]);
    c.start();
    announce(window, createFakeWallet().provider, { name: "A", rdns: "com.a.wallet" });
    expect(c.getSnapshot().wallets).toMatchObject([{ name: "A", rdns: "com.a.wallet" }]);
    expect(Object.keys(c.getSnapshot().wallets[0])).toEqual(["id", "name", "rdns"]);
  });
  it("offers window.ethereum only when no EIP-6963 wallet announced", () => {
    (window as { ethereum?: unknown }).ethereum = createFakeWallet().provider;
    const c = createWalletController(window as unknown as WalletWindow);
    controllers.push(c);
    c.start();
    expect(c.getSnapshot().wallets).toMatchObject([{ id: "legacy", name: "Browser wallet" }]);
    announce(window, createFakeWallet().provider, { name: "Real" });
    c.refresh();
    expect(c.getSnapshot().wallets.map((w) => w.name)).toEqual(["Real"]);
  });
  it("refresh finds a wallet that loaded late", () => {
    const c = createWalletController(window as unknown as WalletWindow);
    controllers.push(c);
    c.start();
    const late = createFakeWallet();
    const onRequest = () => announce(window, late.provider, { name: "Late" });
    window.addEventListener("eip6963:requestProvider", onRequest);
    c.refresh();
    window.removeEventListener("eip6963:requestProvider", onRequest);
    expect(c.getSnapshot().wallets.map((w) => w.name)).toEqual(["Late"]);
  });
  it("is inert without a window (server rendering)", async () => {
    const c = createWalletController(undefined);
    c.start();
    c.refresh();
    await c.connect("x");
    expect(c.getSnapshot()).toBe(c.getServerSnapshot());
  });
});

describe("connecting", () => {
  it("connects: asks for accounts then the chain, nothing else", async () => {
    const { wallet, controller, id, snap } = setup();
    const p = controller.connect(id);
    expect(snap()).toMatchObject({ phase: "connecting", wallet: { name: "Test Wallet" } });
    await p;
    expect(snap()).toMatchObject({
      phase: "connected",
      account: ACCOUNT.toLowerCase(),
      chainId: "8453",
      network: "base",
      notice: null,
      switching: false,
    });
    expect(wallet.methods()).toEqual(["eth_requestAccounts", "eth_chainId"]);
    expect(wallet.listenerCount("accountsChanged")).toBe(1);
    expect(wallet.listenerCount("chainChanged")).toBe(1);
    expect(wallet.listenerCount("disconnect")).toBe(1);
  });
  it("only ever calls allowlisted methods, across a whole session", async () => {
    const { wallet, controller, id } = setup({ chainId: "0x1" });
    await controller.connect(id);
    await controller.switchToBase();
    controller.disconnect();
    for (const m of wallet.methods()) expect(WALLET_METHODS as readonly string[]).toContain(m);
  });
  it("a declined request leaves nothing connected and attaches nothing", async () => {
    const { wallet, controller, id, snap } = setup({
      reject: { eth_requestAccounts: { code: 4001 } },
    });
    await controller.connect(id);
    expect(snap()).toMatchObject({ phase: "disconnected", account: null, notice: "rejected" });
    expect(wallet.totalListeners()).toBe(0);
  });
  it("tells the user a request is already open (-32002)", async () => {
    const { controller, id, snap } = setup({ reject: { eth_requestAccounts: { code: -32002 } } });
    await controller.connect(id);
    expect(snap().notice).toBe("pending");
  });
  it("any other failure is a generic one, never the wallet's own message", async () => {
    const { controller, id, snap } = setup({
      reject: { eth_requestAccounts: { code: -32603, message: "<script>alert(1)</script>" } },
    });
    await controller.connect(id);
    expect(snap().notice).toBe("failed");
    expect(JSON.stringify(snap())).not.toContain("script");
  });
  it("an empty account list is 'no account'", async () => {
    const { controller, id, snap } = setup({ accounts: [] });
    await controller.connect(id);
    expect(snap()).toMatchObject({ phase: "disconnected", notice: "no-account" });
  });
  it.each([["0xabc"], [[123]], [null], [{}], [["0x12"]]])(
    "malformed accounts %j are refused (bad-data)",
    async (accounts) => {
      const { wallet, controller, id, snap } = setup({ accounts });
      await controller.connect(id);
      expect(snap()).toMatchObject({ phase: "disconnected", account: null, notice: "bad-data" });
      expect(wallet.totalListeners()).toBe(0);
    },
  );
  it("a chain id that cannot be read leaves the network unknown, still connected", async () => {
    const { controller, id, snap } = setup({ reject: { eth_chainId: { code: 4900 } } });
    await controller.connect(id);
    expect(snap()).toMatchObject({ phase: "connected", chainId: null, network: "unknown" });
  });
  it("a non-canonical chain id is 'unknown', never assumed to be Base", async () => {
    const { controller, id, snap } = setup({ chainId: 8453 });
    await controller.connect(id);
    expect(snap()).toMatchObject({ chainId: null, network: "unknown" });
  });
  it("another chain is 'other' with its decimal id", async () => {
    const { controller, id, snap } = setup({ chainId: "0x1" });
    await controller.connect(id);
    expect(snap()).toMatchObject({ chainId: "1", network: "other" });
  });
  it("ignores a second connect while one is waiting, and unknown wallet ids", async () => {
    const { wallet, controller, id } = setup({ hang: ["eth_requestAccounts"] });
    const first = controller.connect(id);
    await controller.connect(id);
    await controller.connect("nope");
    expect(wallet.methods()).toEqual(["eth_requestAccounts"]);
    controller.disconnect();
    wallet.release();
    await first;
  });
  it("cancelling while waiting wins: a late answer does not connect or attach", async () => {
    const { wallet, controller, id, snap } = setup({ hang: ["eth_requestAccounts"] });
    const pending = controller.connect(id);
    controller.disconnect();
    expect(snap().phase).toBe("disconnected");
    wallet.release();
    await pending;
    expect(snap()).toMatchObject({ phase: "disconnected", account: null, notice: null });
    expect(wallet.totalListeners()).toBe(0);
  });
});

describe("account and chain changes", () => {
  async function connected(options: FakeWalletOptions = {}) {
    const s = setup(options);
    await s.controller.connect(s.id);
    return s;
  }
  it("follows accountsChanged, using the first account", async () => {
    const { wallet, snap } = await connected();
    wallet.emit("accountsChanged", [OTHER_ACCOUNT, ACCOUNT]);
    expect(snap().account).toBe(OTHER_ACCOUNT);
    expect(snap().phase).toBe("connected");
  });
  it("an empty accountsChanged disconnects (locked or revoked) and detaches", async () => {
    const { wallet, snap } = await connected();
    wallet.emit("accountsChanged", []);
    expect(snap()).toMatchObject({ phase: "disconnected", account: null, notice: "locked" });
    expect(wallet.totalListeners()).toBe(0);
  });
  it.each([["0xabc"], [[5]], [undefined], [null]])(
    "a malformed accountsChanged %j disconnects instead of trusting it",
    async (value) => {
      const { wallet, snap } = await connected();
      wallet.emit("accountsChanged", value);
      expect(snap()).toMatchObject({ phase: "disconnected", account: null, notice: "bad-data" });
    },
  );
  it("follows chainChanged between Base and other networks", async () => {
    const { wallet, snap } = await connected();
    wallet.emit("chainChanged", "0x1");
    expect(snap()).toMatchObject({ chainId: "1", network: "other" });
    wallet.emit("chainChanged", "0x2105");
    expect(snap()).toMatchObject({ chainId: "8453", network: "base" });
  });
  it.each([[8453], ["8453"], [undefined], ["0x02105"], [{}]])(
    "a malformed chainChanged %j becomes unknown, never Base",
    async (value) => {
      const { wallet, snap } = await connected();
      wallet.emit("chainChanged", value);
      expect(snap()).toMatchObject({ chainId: null, network: "unknown", phase: "connected" });
    },
  );
  it("a disconnect event from the provider disconnects", async () => {
    const { wallet, snap } = await connected();
    wallet.emit("disconnect", { code: 1013 });
    expect(snap()).toMatchObject({ phase: "disconnected", notice: "provider-disconnected" });
    expect(wallet.totalListeners()).toBe(0);
  });
  it("disconnect() clears everything and removes every listener; later events do nothing", async () => {
    const { wallet, controller, snap } = await connected();
    controller.disconnect();
    expect(snap()).toMatchObject({
      phase: "disconnected",
      wallet: null,
      account: null,
      chainId: null,
      network: "unknown",
      notice: null,
    });
    expect(wallet.totalListeners()).toBe(0);
    wallet.emit("accountsChanged", [OTHER_ACCOUNT]);
    wallet.emit("chainChanged", "0x1");
    expect(snap().account).toBeNull();
    expect(snap().phase).toBe("disconnected");
  });
  it("switching to another wallet detaches the first one completely", async () => {
    const first = setup();
    await first.controller.connect(first.id);
    const second = createFakeWallet({ accounts: [OTHER_ACCOUNT] });
    const id2 = uuid();
    announce(window, second.provider, { uuid: id2, name: "Second" });
    await first.controller.connect(id2);
    expect(first.wallet.totalListeners()).toBe(0);
    expect(first.snap()).toMatchObject({ account: OTHER_ACCOUNT, wallet: { name: "Second" } });
    first.wallet.emit("accountsChanged", [ACCOUNT]);
    expect(first.snap().account).toBe(OTHER_ACCOUNT);
  });
  it("events from a replaced attempt never overwrite the current state", async () => {
    const { wallet, controller, id, snap } = await connected();
    controller.disconnect();
    await controller.connect(id);
    wallet.emit("chainChanged", "0x1");
    expect(snap().network).toBe("other"); // the live listener of the current attempt
    expect(wallet.listenerCount("chainChanged")).toBe(1);
  });
});

describe("switching to Base", () => {
  it("asks the wallet to switch to 0x2105 and then reads the chain again", async () => {
    const { wallet, controller, id, snap } = setup({ chainId: "0x1" });
    await controller.connect(id);
    expect(snap().network).toBe("other");
    await controller.switchToBase();
    expect(wallet.calls.at(-2)).toEqual({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: "0x2105" }],
    });
    expect(snap()).toMatchObject({ network: "base", switching: false, notice: null });
  });
  it("a declined switch is reported and changes nothing else", async () => {
    const { controller, id, snap } = setup({
      chainId: "0x1",
      reject: { wallet_switchEthereumChain: { code: 4001 } },
    });
    await controller.connect(id);
    await controller.switchToBase();
    expect(snap()).toMatchObject({
      phase: "connected",
      network: "other",
      switching: false,
      notice: "switch-rejected",
    });
  });
  it("an unknown-chain error (4902) never leads to adding a chain", async () => {
    const { wallet, controller, id, snap } = setup({
      chainId: "0x1",
      reject: { wallet_switchEthereumChain: { code: 4902 } },
    });
    await controller.connect(id);
    await controller.switchToBase();
    expect(snap().notice).toBe("switch-failed");
    expect(wallet.methods().filter((m) => m.includes("add"))).toEqual([]);
  });
  it("does nothing unless connected, and not twice at once", async () => {
    const idle = setup({ chainId: "0x1" });
    await idle.controller.switchToBase();
    expect(idle.wallet.calls).toEqual([]);

    const { wallet, controller, id } = setup({
      chainId: "0x1",
      hang: ["wallet_switchEthereumChain"],
    });
    await controller.connect(id);
    const first = controller.switchToBase();
    await controller.switchToBase();
    expect(wallet.methods().filter((m) => m === "wallet_switchEthereumChain")).toHaveLength(1);
    wallet.release();
    await first;
  });
  it("a switch answered after disconnecting does not touch the new state", async () => {
    const { wallet, controller, id, snap } = setup({
      chainId: "0x1",
      hang: ["wallet_switchEthereumChain"],
    });
    await controller.connect(id);
    const pending = controller.switchToBase();
    controller.disconnect();
    wallet.release();
    await pending;
    expect(snap()).toMatchObject({ phase: "disconnected", switching: false, network: "unknown" });
  });
});

describe("snapshots", () => {
  it("are stable between changes (required by useSyncExternalStore) and the server one is fixed", async () => {
    const { controller, id } = setup();
    expect(controller.getSnapshot()).toBe(controller.getSnapshot());
    const before = controller.getSnapshot();
    await controller.connect(id);
    expect(controller.getSnapshot()).not.toBe(before);
    expect(controller.getServerSnapshot()).toBe(controller.getServerSnapshot());
    expect(controller.getServerSnapshot()).toMatchObject({ phase: "disconnected", wallets: [] });
  });
  it("notice texts exist for every kind and are plain text", () => {
    for (const text of Object.values(NOTICE_TEXT)) expect(text).toMatch(/^[A-Z].*\.$/);
  });
});

describe("a provider that throws while we clean up (untrusted provider)", () => {
  /** Make removeListener throw, counting every attempt. */
  function throwingCleanup(wallet: ReturnType<typeof createFakeWallet>) {
    const attempts: string[] = [];
    const real = wallet.provider.removeListener.bind(wallet.provider);
    wallet.provider.removeListener = (event: string, listener: (...a: unknown[]) => void) => {
      attempts.push(event);
      if (event === "accountsChanged") throw new Error("boom");
      return real(event, listener);
    };
    return attempts;
  }

  it("disconnect() still clears the state, does not throw, and still tries every removal", async () => {
    const { wallet, controller, id, snap } = setup();
    await controller.connect(id);
    const attempts = throwingCleanup(wallet);
    expect(() => controller.disconnect()).not.toThrow();
    expect(snap()).toMatchObject({
      phase: "disconnected",
      wallet: null,
      account: null,
      chainId: null,
      network: "unknown",
      switching: false,
    });
    expect(attempts).toEqual(["accountsChanged", "chainChanged", "disconnect"]);
    // the removals that did not throw went through
    expect(wallet.listenerCount("chainChanged")).toBe(0);
    expect(wallet.listenerCount("disconnect")).toBe(0);
    // a second disconnect is harmless and the controller can connect again
    expect(() => controller.disconnect()).not.toThrow();
    await controller.connect(id);
    expect(snap().phase).toBe("connected");
  });
  it("a malformed accountsChanged still disconnects when cleanup throws", async () => {
    const { wallet, controller, id, snap } = setup();
    await controller.connect(id);
    throwingCleanup(wallet);
    expect(() => wallet.emit("accountsChanged", "garbage")).not.toThrow();
    expect(snap()).toMatchObject({ phase: "disconnected", account: null, notice: "bad-data" });
  });
  it("the leftover listener of the dead attempt cannot change the new state", async () => {
    const { wallet, controller, id, snap } = setup();
    await controller.connect(id);
    throwingCleanup(wallet);
    controller.disconnect();
    wallet.emit("accountsChanged", [OTHER_ACCOUNT]); // its removal threw, so it is still attached
    expect(snap()).toMatchObject({ phase: "disconnected", account: null });
  });
  it("a provider disconnect event and a wallet switch both clear state when cleanup throws", async () => {
    const first = setup();
    await first.controller.connect(first.id);
    throwingCleanup(first.wallet);
    first.wallet.emit("disconnect", { code: 1013 });
    expect(first.snap()).toMatchObject({ phase: "disconnected", notice: "provider-disconnected" });

    const a = setup();
    await a.controller.connect(a.id);
    throwingCleanup(a.wallet);
    const second = createFakeWallet({ accounts: [OTHER_ACCOUNT] });
    const id2 = uuid();
    announce(window, second.provider, { uuid: id2, name: "Second" });
    await a.controller.connect(id2);
    expect(a.snap()).toMatchObject({ phase: "connected", account: OTHER_ACCOUNT });
  });
});

describe("a chain read answered after a newer chainChanged (stale read)", () => {
  it("connect: the stale answer does not overwrite the event", async () => {
    const { wallet, controller, id, snap } = setup({ hang: ["eth_chainId"] });
    const pending = controller.connect(id);
    await new Promise((r) => setTimeout(r, 0));
    expect(snap().phase).toBe("connected");
    wallet.emit("chainChanged", "0x1"); // the wallet is now on chain 1
    expect(snap()).toMatchObject({ network: "other", chainId: "1" });
    wallet.state.chainId = "0x2105"; // the in-flight read is answered with the OLD chain
    wallet.release();
    await pending;
    expect(snap()).toMatchObject({ network: "other", chainId: "1" });
  });
  it("switch: the stale answer does not overwrite the event, and switching still ends", async () => {
    const { wallet, controller, id, snap } = setup({ chainId: "0x1" });
    await controller.connect(id);
    wallet.state.hang.add("eth_chainId");
    const pending = controller.switchToBase();
    await new Promise((r) => setTimeout(r, 0));
    wallet.emit("chainChanged", "0x2105");
    wallet.state.chainId = "0x1"; // stale answer
    wallet.release();
    await pending;
    expect(snap()).toMatchObject({ network: "base", chainId: "8453", switching: false });
  });
  it("an unreadable newer event is not turned into Base by an older read", async () => {
    const { wallet, controller, id, snap } = setup({ hang: ["eth_chainId"] });
    const pending = controller.connect(id);
    await new Promise((r) => setTimeout(r, 0));
    wallet.emit("chainChanged", 8453); // not a canonical hex string
    wallet.state.chainId = "0x2105";
    wallet.release();
    await pending;
    expect(snap()).toMatchObject({ network: "unknown", chainId: null });
  });
  it("without a newer event the read still applies (control)", async () => {
    const { wallet, controller, id, snap } = setup({ hang: ["eth_chainId"], chainId: "0x1" });
    const pending = controller.connect(id);
    await new Promise((r) => setTimeout(r, 0));
    wallet.release();
    await pending;
    expect(snap()).toMatchObject({ network: "other", chainId: "1" });
  });
  it("an event from a dead attempt does not count as newer for the current one", async () => {
    const { wallet, controller, id, snap } = setup({ hang: ["eth_chainId"], chainId: "0x1" });
    const pending = controller.connect(id);
    await new Promise((r) => setTimeout(r, 0));
    wallet.release();
    await pending;
    controller.disconnect();
    wallet.state.hang.clear();
    await controller.connect(id);
    wallet.emit("chainChanged", "0x2105");
    expect(snap().network).toBe("base");
  });
});
