import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { createWalletController } from "@/lib/wallet/controller";
import type { WalletWindow } from "@/lib/wallet/discovery";
import { AccountBalances } from "./account-balances";
import { YourBalance } from "./your-balance";
import { ForkChainProvider } from "./fork-mode";
import { WalletContext } from "./wallet-context";

const A = ACCOUNT.toLowerCase();
const T1 = "0x" + "a1".repeat(20);
const T2 = "0x" + "a2".repeat(20);
const T3 = "0x" + "a3".repeat(20);
const TOKENS = [
  { address: T1, name: "Alpha Token", symbol: "ALPHA" },
  { address: T2, name: "Beta Token", symbol: "BETA" },
  { address: T3, name: "Gamma Token", symbol: "GAMMA" },
];
const details = Object.fromEntries(
  TOKENS.map((t) => [t.address, <span key={t.address}>{`tax-and-warnings-for-${t.symbol}`}</span>]),
);
const ETH = BigInt("1500000000000000000");
const world = (): World => ({
  eth: { [A]: ETH },
  tokens: {
    [T1]: { balances: { [A]: BigInt("2500000000000000000") }, decimals: BigInt(18) },
    [T2]: { balances: {}, decimals: BigInt(18) },
    // T3 has no contract: unreadable
  },
});

const controllers: ReturnType<typeof createWalletController>[] = [];
afterEach(() => {
  cleanup();
  controllers.splice(0).forEach((c) => c.dispose());
});

function mount(
  ui: React.ReactElement,
  options: FakeWalletOptions & { w?: World; connect?: boolean } = {},
) {
  const w = options.w ?? world();
  const wallet = createFakeWallet({ respond: worldResponder(w), ...options });
  const controller = createWalletController(window as unknown as WalletWindow);
  controllers.push(controller);
  controller.start();
  const id = uuid();
  announce(window, wallet.provider, { uuid: id });
  render(<WalletContext.Provider value={controller}>{ui}</WalletContext.Provider>);
  const connect = () => act(async () => void (await controller.connect(id)));
  return { wallet, controller, w, connect };
}

describe("AccountBalances", () => {
  it("before connecting: asks to connect and reads nothing", () => {
    const { wallet } = mount(<AccountBalances tokens={TOKENS} details={details} />);
    expect(screen.getByText(/Connect a wallet with the button in the header/)).toBeInTheDocument();
    expect(wallet.calls).toEqual([]);
    expect(document.body.textContent).not.toMatch(/ETH\b/);
  });

  it("shows ETH, only the held tokens (with tax and warnings from the server) and an honest summary", async () => {
    const { connect } = mount(<AccountBalances tokens={TOKENS} details={details} />);
    await connect();
    expect(await screen.findByText("1.5 ETH")).toBeInTheDocument();
    const list = screen.getByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByRole("link", { name: /Alpha Token/ })).toHaveAttribute(
      "href",
      `/token/${T1}`,
    );
    expect(within(list).getByText("2.5")).toBeInTheDocument();
    expect(within(list).getByText("tax-and-warnings-for-ALPHA")).toBeInTheDocument();
    expect(
      screen.getByText(/Checked 3 tokens: 1 held, 1 not held, 1 could not be read\./),
    ).toBeInTheDocument();
    // the unreadable token is named and explicitly not shown as zero
    expect(
      screen.getByText(/Could not be read \(not shown as zero\): GAMMA\./),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Beta Token/)).toBeNull();
    expect(screen.queryByText(/Gamma Token/)).toBeNull();
  });

  it("never invents values: no USD, no totals, no price", async () => {
    const { connect } = mount(<AccountBalances tokens={TOKENS} details={details} />);
    await connect();
    await screen.findByText("1.5 ETH");
    expect(document.body.textContent).not.toMatch(/\$|USD|total|worth|value/i);
  });

  it("says plainly when nothing is held, and that this is not the full portfolio", async () => {
    const w = world();
    w.tokens[T1].balances = {};
    const { connect } = mount(<AccountBalances tokens={TOKENS} details={details} />, { w });
    await connect();
    expect(
      await screen.findByText(/None of the tokens checked are held by this account\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/not your full portfolio/)).toBeInTheDocument();
  });

  it("when every token is unreadable it says no balance could be read (never 'you hold none')", async () => {
    const { connect } = mount(<AccountBalances tokens={TOKENS} details={details} />, {
      w: { eth: { [A]: ETH }, tokens: {} },
    });
    await connect();
    expect(await screen.findByText(/No token balance could be read\./)).toBeInTheDocument();
    expect(screen.queryByText(/None of the tokens checked are held/)).toBeNull();
  });

  it("an unreadable ETH balance is Unavailable with a note, never 0", async () => {
    const { connect } = mount(<AccountBalances tokens={TOKENS} details={details} />, {
      reject: { eth_getBalance: { code: -32000 } },
    });
    await connect();
    expect(
      await screen.findByText(/The ETH balance could not be read\. This is not a zero balance\./),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^0 ETH/)).toBeNull();
  });

  it("a real zero ETH balance reads 0 ETH", async () => {
    const w = world();
    w.eth = {};
    const { connect } = mount(<AccountBalances tokens={TOKENS} details={details} />, { w });
    await connect();
    expect(await screen.findByText("0 ETH")).toBeInTheDocument();
  });

  it("on another network it reads nothing and offers Switch to Base; switching then loads", async () => {
    const { wallet, connect } = mount(<AccountBalances tokens={TOKENS} details={details} />, {
      chainId: "0x1",
    });
    await connect();
    expect(screen.getByText(/another network \(chain 1\)/)).toBeInTheDocument();
    expect(wallet.methods()).not.toContain("eth_getBalance");
    expect(wallet.methods().filter((m) => m === "eth_call")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Switch to Base" }));
    expect(await screen.findByText("1.5 ETH")).toBeInTheDocument();
  });

  it("follows an account change: the old account's balances never show for the new one", async () => {
    const w = world();
    w.eth[OTHER_ACCOUNT] = BigInt("7000000000000000000");
    const { wallet, connect } = mount(<AccountBalances tokens={TOKENS} details={details} />, { w });
    await connect();
    expect(await screen.findByText("1.5 ETH")).toBeInTheDocument();
    act(() => wallet.emit("accountsChanged", [OTHER_ACCOUNT]));
    expect(screen.queryByText("1.5 ETH")).toBeNull();
    expect(await screen.findByText("7 ETH")).toBeInTheDocument();
    expect(screen.queryByText("2.5")).toBeNull();
    expect(screen.getByText(/0x1111…1111/)).toBeInTheDocument();
  });

  it("a network change away from Base hides the balances at once", async () => {
    const { wallet, connect } = mount(<AccountBalances tokens={TOKENS} details={details} />);
    await connect();
    await screen.findByText("1.5 ETH");
    act(() => wallet.emit("chainChanged", "0x1"));
    expect(screen.queryByText("1.5 ETH")).toBeNull();
    expect(screen.getByText(/another network/)).toBeInTheDocument();
  });

  it("a late answer for the previous account is dropped (stale request)", async () => {
    const w = world();
    w.eth[OTHER_ACCOUNT] = BigInt("7000000000000000000");
    const { wallet, connect } = mount(<AccountBalances tokens={TOKENS} details={details} />, {
      w,
      hang: ["eth_getBalance"],
    });
    await connect();
    await screen.findByText(/Reading balances from your wallet/);
    wallet.state.hang.clear();
    act(() => wallet.emit("accountsChanged", [OTHER_ACCOUNT]));
    await act(async () => wallet.release()); // the first read now answers, for the OLD account
    expect(await screen.findByText("7 ETH")).toBeInTheDocument();
    expect(screen.queryByText("1.5 ETH")).toBeNull();
  });

  it("refresh reads again and shows what changed", async () => {
    const { w, connect } = mount(<AccountBalances tokens={TOKENS} details={details} />);
    await connect();
    await screen.findByText("1.5 ETH");
    w.eth[A] = BigInt("2000000000000000000");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("2 ETH")).toBeInTheDocument();
  });

  it("disconnecting removes the balances", async () => {
    const { controller, connect } = mount(<AccountBalances tokens={TOKENS} details={details} />);
    await connect();
    await screen.findByText("1.5 ETH");
    act(() => controller.disconnect());
    expect(screen.queryByText("1.5 ETH")).toBeNull();
    expect(screen.getByText(/Connect a wallet/)).toBeInTheDocument();
  });

  it("shows 'not shown' when the network cannot be re-confirmed after reading", async () => {
    const { wallet, connect } = mount(<AccountBalances tokens={TOKENS} details={details} />);
    await connect();
    await screen.findByText("1.5 ETH");
    // second read: the wallet now refuses eth_chainId
    wallet.state.reject.eth_chainId = { code: 4900 };
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Balances not shown")).toBeInTheDocument();
    expect(screen.getByText(/could not confirm your wallet is still on Base/)).toBeInTheDocument();
    expect(screen.queryByText("1.5 ETH")).toBeNull();
  });

  it("reads only on connect and refresh: no polling", async () => {
    const { wallet, connect } = mount(<AccountBalances tokens={TOKENS} details={details} />);
    await connect();
    await screen.findByText("1.5 ETH");
    const n = wallet.calls.length;
    await new Promise((r) => setTimeout(r, 150));
    expect(wallet.calls.length).toBe(n);
  });
});

describe("YourBalance (token page)", () => {
  const view = () => <YourBalance address={T1} symbol="ALPHA" />;

  it("asks to connect first and reads nothing", () => {
    const { wallet } = mount(view());
    expect(screen.getByText(/Connect a wallet with the button in the header/)).toBeInTheDocument();
    expect(wallet.calls).toEqual([]);
  });
  it("shows the balance of this token only (no ETH read), with its symbol and no USD", async () => {
    const { wallet, connect } = mount(view());
    await connect();
    expect(await screen.findByText("2.5 ALPHA")).toBeInTheDocument();
    expect(wallet.methods()).not.toContain("eth_getBalance");
    expect(
      screen.getByText(
        /As reported by your wallet's connection to Base; Bodycount cannot verify it\. No USD value is shown\./,
      ),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\$/);
  });
  it("a successful read of zero says 0", async () => {
    const w = world();
    w.tokens[T1].balances = {};
    const { connect } = mount(view(), { w });
    await connect();
    expect(await screen.findByText("0 ALPHA")).toBeInTheDocument();
  });
  it("an unreadable balance is never shown as zero", async () => {
    const w = world();
    w.tokens[T1].fail = { code: -32000 };
    const { connect } = mount(view(), { w });
    await connect();
    expect(
      await screen.findByText(/Could not be read from your wallet\. This is not a zero balance\./),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^0 ALPHA/)).toBeNull();
  });
  it("a token that is not a contract is unreadable, not zero", async () => {
    const { connect } = mount(<YourBalance address={T3} symbol="GAMMA" />);
    await connect();
    expect(await screen.findByText(/This is not a zero balance/)).toBeInTheDocument();
  });
  it("on another network: offers Switch to Base and reads nothing", async () => {
    const { wallet, connect } = mount(view(), { chainId: "0x1" });
    await connect();
    expect(screen.getByRole("button", { name: "Switch to Base" })).toBeInTheDocument();
    expect(wallet.methods()).not.toContain("eth_call");
  });
  it("in fork mode on the fork chain: explains that balances are read on Base, reads nothing", async () => {
    const { wallet, connect } = mount(
      <ForkChainProvider chainId={31337}>
        <YourBalance address={T1} symbol="ALPHA" />
      </ForkChainProvider>,
      { chainId: "0x7a69" },
    );
    await connect();
    expect(
      screen.getByText(/Your wallet is on the local test fork \(chain 31337\)/),
    ).toBeInTheDocument();
    expect(screen.getByText(/The sell panel shows the fork balance/)).toBeInTheDocument();
    expect(screen.queryByText(/another network/)).toBeNull();
    expect(wallet.methods()).not.toContain("eth_call");
    expect(wallet.methods()).not.toContain("eth_getBalance");
  });
  it("updates when the account changes", async () => {
    const w = world();
    w.tokens[T1].balances[OTHER_ACCOUNT] = BigInt("9000000000000000000");
    const { wallet, connect } = mount(view(), { w });
    await connect();
    await screen.findByText("2.5 ALPHA");
    act(() => wallet.emit("accountsChanged", [OTHER_ACCOUNT]));
    await waitFor(() => expect(screen.getByText("9 ALPHA")).toBeInTheDocument());
    expect(screen.queryByText("2.5 ALPHA")).toBeNull();
  });
});
