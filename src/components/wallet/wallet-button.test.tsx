import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACCOUNT,
  OTHER_ACCOUNT,
  announce,
  createFakeWallet,
  uuid,
  type FakeWalletOptions,
} from "../../../tests/fake-wallet";
import { createWalletController } from "@/lib/wallet/controller";
import type { WalletWindow } from "@/lib/wallet/discovery";
import { WalletContext } from "./wallet-context";
import { ForkChainProvider } from "./fork-mode";
import { WalletButton } from "./wallet-button";

const controllers: ReturnType<typeof createWalletController>[] = [];
afterEach(() => {
  cleanup();
  controllers.splice(0).forEach((c) => c.dispose());
});

function mount(
  options: FakeWalletOptions | null = {},
  name = "Test Wallet",
  forkChainId: number | null = null,
) {
  const controller = createWalletController(window as unknown as WalletWindow);
  controllers.push(controller);
  const wallet = options ? createFakeWallet(options) : null;
  const view = render(
    <WalletContext.Provider value={controller}>
      <ForkChainProvider chainId={forkChainId}>
        <WalletButton />
      </ForkChainProvider>
    </WalletContext.Provider>,
  );
  if (wallet) act(() => void announce(window, wallet.provider, { uuid: uuid(), name }));
  return { wallet, controller, ...view };
}

const open = () => fireEvent.click(screen.getByRole("button", { name: /connect wallet/i }));

describe("WalletButton", () => {
  it("renders disconnected and asks the wallet for nothing until a connect button is pressed", () => {
    const { wallet } = mount();
    const trigger = screen.getByRole("button", { name: "Connect wallet" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    open();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(wallet!.calls).toEqual([]);
  });

  it("says it is read-only and never asks to sign", () => {
    mount();
    open();
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/never asks you to sign, approve or send anything/);
    expect(text).toMatch(/buying and selling are switched off on this server/);
    expect(text).not.toMatch(/cannot move your funds|secure|safe/i);
    expect(text).toMatch(/not stored/);
  });

  it("with no wallet, offers to open this page inside a wallet app", () => {
    mount(null);
    open();
    expect(screen.getByText(/No wallet in this browser/)).toBeInTheDocument();
    const links = within(
      screen.getByRole("list", { name: "Open this page in a wallet app" }),
    ).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual([
      "Open in MetaMask",
      "Open in Coinbase Wallet",
      "Open in Phantom",
    ]);
    // Same tab (a universal link opens the app), and every link points at this site only.
    for (const a of links) {
      expect(a).not.toHaveAttribute("target");
      expect(decodeURIComponent(a.getAttribute("href") ?? "")).toContain("www.bodycountai.lol/");
    }
    expect(screen.queryByRole("button", { name: /^Connect (?!wallet)/ })).toBeNull();
  });

  it("connects, then shows the short address and Base in the header and the full address in the panel", async () => {
    const { wallet } = mount();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
    const header = await screen.findByRole("button", { name: /0xabcd…ef01/ });
    expect(header).toHaveTextContent("Base");
    expect(wallet!.methods()).toEqual(["eth_requestAccounts", "eth_chainId"]);
    const link = screen.getByRole("link", { name: new RegExp(ACCOUNT.toLowerCase()) });
    expect(link).toHaveAttribute("href", `https://basescan.org/address/${ACCOUNT.toLowerCase()}`);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText("Connected with Test Wallet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch to Base" })).toBeNull();
  });

  it("follows an account change made in the wallet", async () => {
    const { wallet } = mount();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
    await screen.findByRole("button", { name: /0xabcd…ef01/ });
    act(() => wallet!.emit("accountsChanged", [OTHER_ACCOUNT]));
    expect(await screen.findByRole("button", { name: /0x1111…1111/ })).toBeInTheDocument();
  });

  it("on another network it says so in words, offers Switch to Base, and switching works", async () => {
    const { wallet } = mount({ chainId: "0x1" });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
    const header = await screen.findByRole("button", { name: /0xabcd…ef01/ });
    expect(header).toHaveTextContent("Wrong network");
    expect(screen.getByText("Wrong network (chain 1)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Switch to Base" }));
    await waitFor(() => expect(header).toHaveTextContent("Base"));
    expect(header).not.toHaveTextContent("Wrong network");
    expect(wallet!.calls.find((c) => c.method === "wallet_switchEthereumChain")?.params).toEqual([
      { chainId: "0x2105" },
    ]);
  });

  it("a network the wallet does not report is shown as not reported, not as Base", async () => {
    mount({ chainId: "bogus" });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
    await screen.findByRole("button", { name: /0xabcd…ef01/ });
    expect(screen.getByText("Network not reported")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Switch to Base" })).toBeInTheDocument();
  });

  it("shows a fixed message when the user declines, never the wallet's own text", async () => {
    mount({ reject: { eth_requestAccounts: { code: 4001, message: "<b>evil</b> wallet text" } } });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "The request was declined in your wallet. Nothing was connected.",
    );
    expect(document.body.textContent).not.toContain("evil");
    expect(screen.getByRole("button", { name: "Connect wallet" })).toBeInTheDocument();
  });

  it("shows waiting and Cancel while the wallet prompt is open; Cancel returns to the list", async () => {
    const { wallet } = mount({ hang: ["eth_requestAccounts"] });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
    expect(await screen.findByText("Waiting for Test Wallet…")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: "Connect Test Wallet" })).toBeInTheDocument();
    act(() => wallet!.release());
    expect(screen.queryByText(/0xabcd/)).toBeNull();
  });

  it("Disconnect forgets the wallet and explains that permission stays in the wallet", async () => {
    const { wallet } = mount();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
    await screen.findByRole("button", { name: /0xabcd…ef01/ });
    expect(screen.getByText(/does not revoke the permission you gave/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("button", { name: "Connect wallet" })).toBeInTheDocument();
    expect(wallet!.totalListeners()).toBe(0);
  });

  it("renders a hostile wallet name as inert text", async () => {
    mount({}, "<img src=x onerror=alert(1)>");
    open();
    const btn = await screen.findByRole("button", { name: /Connect <img/ });
    expect(btn.querySelector("img")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });

  it("Escape closes the panel and returns focus to the button", () => {
    mount();
    open();
    const trigger = screen.getByRole("button", { name: "Connect wallet" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("clicking outside closes the panel", () => {
    mount();
    open();
    fireEvent.pointerDown(document.body);
    expect(screen.getByRole("button", { name: "Connect wallet" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("the panel never contains a sign, approve, swap or send control", async () => {
    mount({ chainId: "0x1" });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
    await screen.findByRole("button", { name: /0xabcd…ef01/ });
    const names = screen.getAllByRole("button").map((b) => b.textContent ?? "");
    for (const n of names) expect(n).not.toMatch(/sign|approve|swap|send|trade|buy|sell|claim/i);
    expect(within(document.body).queryByRole("textbox")).toBeNull();
  });

  describe("in fork mode (local test fork, chain 31337)", () => {
    it("before connecting, says sends go to the local fork only, never to Base", () => {
      mount({}, "Test Wallet", 31337);
      open();
      const text = document.body.textContent ?? "";
      expect(text).toMatch(/to the local fork \(chain 31337\) only, never to Base/);
      expect(text).toMatch(/never asks you to sign a message/);
      expect(text).not.toMatch(/buying and selling are switched off/);
      expect(text).not.toMatch(/secure|safe/i);
    });

    it("on the fork chain it names the fork instead of calling it a wrong network", async () => {
      mount({ chainId: "0x7a69" }, "Test Wallet", 31337);
      open();
      fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
      const header = await screen.findByRole("button", { name: /0xabcd…ef01/ });
      expect(header).toHaveTextContent("Local fork");
      expect(header).not.toHaveTextContent("Wrong network");
      expect(screen.getByText("Local fork (chain 31337)")).toBeInTheDocument();
      expect(screen.getByText(/never to Base/)).toBeInTheDocument();
    });

    it("on a third network it is still a wrong network and names both choices", async () => {
      mount({ chainId: "0x1" }, "Test Wallet", 31337);
      open();
      fireEvent.click(await screen.findByRole("button", { name: "Connect Test Wallet" }));
      const header = await screen.findByRole("button", { name: /0xabcd…ef01/ });
      expect(header).toHaveTextContent("Wrong network");
      expect(screen.getByText("Wrong network (chain 1)")).toBeInTheDocument();
      expect(screen.getByText(/local test fork \(chain 31337\)/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Switch to Base" })).toBeInTheDocument();
    });

    it("a fork chain id equal to Base's is ignored (treated as no fork)", async () => {
      mount({ chainId: "0x1" }, "Test Wallet", 8453);
      open();
      expect(document.body.textContent).toMatch(/buying and selling are switched off/);
    });
  });
});
