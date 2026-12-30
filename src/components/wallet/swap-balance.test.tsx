import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACCOUNT,
  announce,
  createFakeWallet,
  uuid,
  worldResponder,
  type World,
} from "../../../tests/fake-wallet";
import { createWalletController } from "@/lib/wallet/controller";
import type { WalletWindow } from "@/lib/wallet/discovery";
import { SwapBalance } from "./swap-balance";
import { announceBalancesChanged } from "./use-balances";
import { WalletContext } from "./wallet-context";

/**
 * PR #39 review L-1: the swap card's balance lines read again after a buy or sell confirms on the
 * page, so the shown balance and MAX use the current value. The re-read uses the same approved
 * wallet reads as any other, and nothing else triggers one.
 */
const A = ACCOUNT.toLowerCase();
const T = "0x" + "b1".repeat(20);

const controllers: ReturnType<typeof createWalletController>[] = [];
afterEach(() => {
  cleanup();
  controllers.splice(0).forEach((c) => c.dispose());
});

async function mount(ui: React.ReactElement, w: World) {
  const wallet = createFakeWallet({ respond: worldResponder(w) });
  const controller = createWalletController(window as unknown as WalletWindow);
  controllers.push(controller);
  controller.start();
  const id = uuid();
  announce(window, wallet.provider, { uuid: id });
  render(<WalletContext.Provider value={controller}>{ui}</WalletContext.Provider>);
  await act(async () => void (await controller.connect(id)));
  return { wallet };
}

describe("SwapBalance: re-read after a confirmed trade", () => {
  it("the token balance and MAX move to the new value after a confirmed trade is announced", async () => {
    const w: World = {
      eth: { [A]: BigInt(0) },
      tokens: { [T]: { balances: { [A]: BigInt("5000000000000000000") }, decimals: BigInt(18) } },
    };
    const { wallet } = await mount(
      <SwapBalance token={T} symbol="TKN" onMax={() => undefined} />,
      w,
    );
    expect(await screen.findByText("5 TKN")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Use your whole balance of 5 TKN/ })).toBeEnabled();
    const before = wallet.calls.length;

    // The trade confirms: the chain now holds more.
    w.tokens[T].balances[A] = BigInt("7500000000000000000");
    act(() => announceBalancesChanged());
    expect(await screen.findByText("7.5 TKN")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Use your whole balance of 7.5 TKN/ })).toBeEnabled();
    const reread = wallet.calls.slice(before).map((c) => c.method);
    expect(reread.filter((m) => m === "eth_call")).toHaveLength(2); // balanceOf + decimals
    expect(reread).not.toContain("eth_sendTransaction");
  });

  it("the ETH balance line reads again too", async () => {
    const w: World = { eth: { [A]: BigInt("2000000000000000000") }, tokens: {} };
    await mount(<SwapBalance token={null} symbol="ETH" />, w);
    expect(await screen.findByText("2 ETH")).toBeInTheDocument();
    w.eth[A] = BigInt("1500000000000000000");
    act(() => announceBalancesChanged());
    expect(await screen.findByText("1.5 ETH")).toBeInTheDocument();
  });

  it("without an announcement the balance is not read again", async () => {
    const w: World = { eth: { [A]: BigInt("2000000000000000000") }, tokens: {} };
    const { wallet } = await mount(<SwapBalance token={null} symbol="ETH" />, w);
    expect(await screen.findByText("2 ETH")).toBeInTheDocument();
    const reads = () => wallet.calls.filter((c) => c.method === "eth_getBalance").length;
    const before = reads();
    w.eth[A] = BigInt("1500000000000000000");
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(reads()).toBe(before);
    expect(screen.getByText("2 ETH")).toBeInTheDocument();
  });
});
