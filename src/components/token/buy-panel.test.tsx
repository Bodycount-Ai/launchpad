import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT, announce, createFakeWallet, uuid } from "../../../tests/fake-wallet";
import { OPEN_WALLET_EVENT } from "@/components/token/swap-ui";
import { BALANCES_CHANGED_EVENT } from "@/components/wallet/use-balances";
import { WalletContext } from "@/components/wallet/wallet-context";
import { createWalletController } from "@/lib/wallet/controller";
import type { WalletWindow } from "@/lib/wallet/discovery";
import { ROUTER, fixture, okEngine } from "@/server/trade/__testing__/swap-world";
import { BuyPanel } from "./buy-panel";

/**
 * The redesigned buy card (fork mode): one main button that always names the next step, the
 * figures shown only for the prepared amount, and every state (waiting, sent, failed) in words.
 * The prepared answer is the server engine's real output for the recorded CLANK pool.
 */
const FORK = 31337;
const FORK_HEX = "0x7a69";
const A = ACCOUNT.toLowerCase();
const TOKEN = fixture.token.toLowerCase();
const HASH = `0x${"ab".repeat(32)}`;

async function prepared() {
  const r = await okEngine().run({ purpose: "send", sender: A as `0x${string}` });
  if (r.status !== "simulated") throw new Error(JSON.stringify(r));
  return JSON.parse(
    JSON.stringify({ ...r, status: "prepared", chainId: FORK, network: "fork" }),
  ) as { quotedAt: number } & Record<string, unknown>;
}

vi.setConfig({ testTimeout: 20_000 });
const controllers: ReturnType<typeof createWalletController>[] = [];
afterEach(() => {
  cleanup();
  controllers.splice(0).forEach((c) => c.dispose());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(opts: {
  chainId?: string;
  connect?: boolean;
  status?: () => Record<string, unknown>;
}) {
  const answer = await prepared();
  const wallet = createFakeWallet({
    chainId: opts.chainId ?? FORK_HEX,
    respond: (m) => (m === "eth_sendTransaction" ? HASH : undefined),
  });
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes("/prepare-buy?")) {
        return Response.json({
          data: answer,
          fetchedAt: new Date(answer.quotedAt * 1000 + 50).toISOString(),
        });
      }
      if (url.startsWith(`/api/tx/${HASH}`) && opts.status) {
        return Response.json({ data: opts.status(), fetchedAt: new Date().toISOString() });
      }
      return new Response(null, { status: 404 });
    }),
  );
  const controller = createWalletController(window as unknown as WalletWindow);
  controllers.push(controller);
  controller.start();
  const id = uuid();
  announce(window, wallet.provider, { uuid: id });
  render(
    <WalletContext.Provider value={controller}>
      <BuyPanel address={TOKEN} symbol="CLANK" tradeChainId={FORK} />
    </WalletContext.Provider>,
  );
  if (opts.connect !== false) await act(async () => void (await controller.connect(id)));
  return { wallet, urls, answer };
}

const sends = (wallet: ReturnType<typeof createFakeWallet>) =>
  wallet.calls.filter((c) => c.method === "eth_sendTransaction");
const main = (name: string | RegExp) => screen.getByRole("button", { name });

describe("BuyPanel swap card (fork mode)", () => {
  it("before a wallet is connected, the main button opens the wallet panel and sends nothing", async () => {
    const { wallet, urls } = await mount({ connect: false });
    const opened = vi.fn();
    window.addEventListener(OPEN_WALLET_EVENT, opened);
    fireEvent.click(main("Connect wallet"));
    window.removeEventListener(OPEN_WALLET_EVENT, opened);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(urls).toEqual([]);
    expect(sends(wallet)).toHaveLength(0);
  });

  it("on another network, says which network to switch to and cannot be pressed", async () => {
    await mount({ chainId: "0x1" });
    expect(main("Switch your wallet to chain 31337")).toBeDisabled();
  });

  it("walks from an amount to a checked quote to the Swap button, with pay above receive", async () => {
    const { answer } = await mount({});
    expect(main("Enter an amount")).toBeDisabled();
    expect(screen.getByText("You pay")).toBeInTheDocument();
    expect(screen.getByText("You receive (estimated)")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("ETH to spend"), { target: { value: "0.01" } });
    fireEvent.click(main("Review buy"));
    const swap = await screen.findByRole("button", { name: "Swap ETH for CLANK" });
    expect(swap).toBeEnabled();
    // The estimate, the minimum and the rate are shown for exactly the amount typed.
    expect(screen.getByText(/Minimum received \(100 bps slippage\)/)).toBeInTheDocument();
    expect(screen.getByText("Rate (after tax)")).toBeInTheDocument();
    expect(screen.getByText(/Can be sent for about/)).toBeInTheDocument();
    expect(answer.amountIn).toBe("10000000000000000");
  });

  it("a quick amount only fills the box: nothing is asked for or sent until Review buy", async () => {
    const { wallet, urls } = await mount({});
    for (const p of ["0.05", "0.1", "0.01"]) {
      fireEvent.click(screen.getByRole("button", { name: `${p} ETH` }));
      expect(screen.getByLabelText("ETH to spend")).toHaveValue(p);
      expect(screen.getByRole("button", { name: `${p} ETH` })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }
    expect(urls).toEqual([]);
    expect(sends(wallet)).toHaveLength(0);
    fireEvent.click(main("Review buy"));
    await screen.findByRole("button", { name: "Swap ETH for CLANK" });
    expect(sends(wallet)).toHaveLength(0);
  });

  it("editing the amount after a quote drops it: the Swap button goes away and nothing is sent", async () => {
    const { wallet, urls } = await mount({});
    fireEvent.change(screen.getByLabelText("ETH to spend"), { target: { value: "0.01" } });
    fireEvent.click(main("Review buy"));
    await screen.findByRole("button", { name: "Swap ETH for CLANK" });
    fireEvent.change(screen.getByLabelText("ETH to spend"), { target: { value: "0.02" } });
    expect(screen.queryByRole("button", { name: "Swap ETH for CLANK" })).toBeNull();
    expect(main("Review buy")).toBeEnabled();
    expect(screen.queryByText(/Can be sent for about/)).toBeNull();
    expect(sends(wallet)).toHaveLength(0);
    expect(urls.filter((u) => u.includes("/prepare-buy?"))).toHaveLength(1);
  });

  it("Swap asks the wallet once, to the pinned router, then shows the failure in words", async () => {
    const { wallet } = await mount({
      status: () => ({
        status: "observed",
        hash: HASH,
        account: A,
        token: TOKEN,
        state: "failed",
        blockNumber: 100,
        confirmations: 5,
        requiredConfirmations: 5,
        received: "0",
      }),
    });
    fireEvent.change(screen.getByLabelText("ETH to spend"), { target: { value: "0.01" } });
    fireEvent.click(main("Review buy"));
    fireEvent.click(await screen.findByRole("button", { name: "Swap ETH for CLANK" }));
    await waitFor(() => expect(sends(wallet)).toHaveLength(1));
    const tx = (sends(wallet)[0].params as { to: string }[])[0];
    expect(tx.to.toLowerCase()).toBe(ROUTER.toLowerCase());
    expect(
      await screen.findByText(/The transaction was included but failed/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    // Still exactly one send: nothing is retried.
    expect(sends(wallet)).toHaveLength(1);
    const status = screen.getAllByRole("status").map((s) => s.textContent ?? "");
    expect(status.some((t) => /failed/.test(t))).toBe(true);
    expect(within(document.body).queryByRole("button", { name: "Swap ETH for CLANK" })).toBeNull();
  });

  it("a confirmed buy asks the page's balances to read again, once; a failed one does not", async () => {
    let state = "failed";
    const answer = () => ({
      status: "observed",
      hash: HASH,
      account: A,
      token: TOKEN,
      state,
      blockNumber: 100,
      confirmations: 5,
      requiredConfirmations: 5,
      received: state === "confirmed" ? "1000000000000000000" : "0",
    });
    const announced = vi.fn();
    window.addEventListener(BALANCES_CHANGED_EVENT, announced);
    try {
      state = "confirmed";
      await mount({ status: answer });
      fireEvent.change(screen.getByLabelText("ETH to spend"), { target: { value: "0.01" } });
      fireEvent.click(main("Review buy"));
      fireEvent.click(await screen.findByRole("button", { name: "Swap ETH for CLANK" }));
      await waitFor(() => expect(announced).toHaveBeenCalledTimes(1), { timeout: 5000 });
      await act(async () => new Promise((r) => setTimeout(r, 50)));
      expect(announced).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(BALANCES_CHANGED_EVENT, announced);
    }
  });
});
