import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT, announce, createFakeWallet, uuid } from "../../../tests/fake-wallet";
import { BALANCES_CHANGED_EVENT } from "@/components/wallet/use-balances";
import { WalletContext } from "@/components/wallet/wallet-context";
import { createWalletController } from "@/lib/wallet/controller";
import type { WalletWindow } from "@/lib/wallet/discovery";
import type { World } from "@/server/trade/__testing__/chain";
import { TOKEN } from "@/server/trade/__testing__/chain";
import { B, TOKENS_25K, okSellEngine } from "@/server/trade/__testing__/swap-world";
import { SellPanel } from "./sell-panel";

/**
 * PR #33 review follow-up: the sell panel itself (fork mode). M-1: a wallet-edited approval is
 * never shown as "the exact approval is in place". M-2: both approvals can be revoked in the app,
 * each with one zero-only wallet request. The prepared answer is the server engine's real output.
 */
const FORK = 31337;
const FORK_HEX = "0x7a69";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const ROUTER = "0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40";
const A = ACCOUNT.toLowerCase();
const HASH = `0x${"cd".repeat(32)}`;
const w = (n: bigint) => n.toString(16).padStart(64, "0");
const aw = (a: string) => `${"0".repeat(24)}${a.slice(2).toLowerCase()}`;
const UINT256_MAX = (BigInt(1) << BigInt(256)) - BigInt(1);

async function preparedFor(world: Partial<World>) {
  const r = await okSellEngine(TOKENS_25K, world).runSend({ slippageBps: 100 });
  if (r.status !== "sell_previewed") throw new Error(JSON.stringify(r));
  // As index.ts sends it in fork mode, for this page's account.
  return JSON.parse(
    JSON.stringify({ ...r, sender: A, status: "sell_prepared", chainId: FORK, network: "fork" }),
  ) as { quotedAt: number } & Record<string, unknown>;
}

type StatusAnswer = Record<string, unknown>;
vi.setConfig({ testTimeout: 20_000 });
const controllers: ReturnType<typeof createWalletController>[] = [];
afterEach(() => {
  cleanup();
  controllers.splice(0).forEach((c) => c.dispose());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(opts: { prepared: Record<string, unknown>; status: () => StatusAnswer }) {
  const wallet = createFakeWallet({
    chainId: FORK_HEX,
    respond: (m) => (m === "eth_sendTransaction" ? HASH : undefined),
  });
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes("/prepare-sell?")) {
        const quotedAt = (opts.prepared as { quotedAt: number }).quotedAt;
        return Response.json({
          data: opts.prepared,
          fetchedAt: new Date(quotedAt * 1000 + 50).toISOString(),
        });
      }
      if (url.startsWith(`/api/tx/${HASH}`)) {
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
      <SellPanel address={TOKEN} symbol="TKN" tradeChainId={FORK} />
    </WalletContext.Provider>,
  );
  await act(async () => void (await controller.connect(id)));
  return { wallet, urls };
}

const sentData = (wallet: ReturnType<typeof createFakeWallet>) =>
  wallet.calls
    .filter((c) => c.method === "eth_sendTransaction")
    .map((c) => (c.params as { to: string; data: string }[])[0]);

async function prepare() {
  fireEvent.change(screen.getByLabelText(/TKN to sell/), { target: { value: "25000" } });
  fireEvent.click(screen.getByRole("button", { name: "Review sell" }));
  await screen.findByText(/Can be used for about/);
}

const observed = (kind: string, extra: StatusAnswer = {}): StatusAnswer => ({
  status: "observed",
  hash: HASH,
  token: TOKEN,
  account: A,
  kind,
  state: "confirmed",
  blockNumber: 100,
  confirmations: 5,
  requiredConfirmations: 5,
  received: "0",
  ...extra,
});

describe("SellPanel (fork mode): M-1, what the wallet actually sent", () => {
  it("an exact token approval reads as the exact approval", async () => {
    const prepared = await preparedFor({ tokenAllowance: B(0), permit2Amount: B(0) });
    const { wallet } = await mount({
      prepared,
      status: () => observed("token_approval", { approved: { amount: TOKENS_25K } }),
    });
    await prepare();
    fireEvent.click(screen.getByRole("button", { name: "Step 1: Approve 25,000 TKN" }));
    await waitFor(() => expect(sentData(wallet)).toHaveLength(1));
    expect(sentData(wallet)[0]).toMatchObject({
      to: TOKEN,
      data: `0x095ea7b3${aw(PERMIT2)}${w(B(TOKENS_25K))}`,
    });
    expect(
      await screen.findByText(/Confirmed: the exact approval is in place/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("a token approval the wallet edited to unlimited is not shown as exact, and can be revoked", async () => {
    const prepared = await preparedFor({ tokenAllowance: B(0), permit2Amount: B(0) });
    await mount({
      prepared,
      status: () => observed("token_approval", { approved: { amount: UINT256_MAX.toString() } }),
    });
    await prepare();
    // Nothing approved yet: nothing to revoke.
    expect(screen.getByText(/Nothing to revoke for this token/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Step 1: Approve 25,000 TKN" }));
    expect(
      await screen.findByText(/Confirmed on the chain, but not as prepared/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert").textContent).toMatch(/different token approval/);
    expect(screen.getByRole("alert").textContent).toMatch(/instead of 25,?000 TKN/);
    expect(screen.queryByText(/the exact approval is in place/)).toBeNull();
    // The larger amount is now what the page knows is approved, and it offers the revocation.
    expect(screen.getByRole("button", { name: "Revoke token approval in wallet" })).toBeEnabled();
  });

  it("a Permit2 approval with an edited expiry is not shown as exact", async () => {
    const prepared = await preparedFor({ permit2Amount: B(0) });
    const approval = (prepared.approvals as { expiration: number }[])[0];
    // The wallet module checks the expiry against this computer's clock: put it at the quote's block.
    vi.spyOn(Date, "now").mockReturnValue(prepared.quotedAt * 1000 + 1000);
    await mount({
      prepared,
      status: () =>
        observed("permit2_approval", {
          approved: { amount: TOKENS_25K, expiration: approval.expiration + 86_400 },
        }),
    });
    await prepare();
    fireEvent.click(screen.getByRole("button", { name: "Step 2: Allow the swap router" }));
    expect(
      await screen.findByText(/Confirmed on the chain, but not as prepared/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert").textContent).toMatch(/expiry .* instead of/);
  });
});

describe("SellPanel (fork mode): M-2, revoking what is left", () => {
  it("before anything was checked, offers both zero-only revocations; one sends approve(Permit2, 0)", async () => {
    const prepared = await preparedFor({});
    const { wallet } = await mount({
      prepared,
      status: () => observed("token_revoke", { approved: { amount: "0" } }),
    });
    expect(screen.getByText(/Not checked since your last step/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revoke Permit2 approval in wallet" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Revoke token approval in wallet" }));
    await waitFor(() => expect(sentData(wallet)).toHaveLength(1));
    expect(sentData(wallet)[0]).toMatchObject({
      to: TOKEN,
      data: `0x095ea7b3${aw(PERMIT2)}${w(B(0))}`,
    });
    expect(
      await screen.findByText(/Confirmed: the approval is now zero/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("after a failed sell, says the approvals stay and offers to revoke both; Permit2's is (0, 0)", async () => {
    const prepared = await preparedFor({});
    let kind = "sell";
    const { wallet } = await mount({
      prepared,
      status: () =>
        kind === "sell"
          ? observed("sell", {
              state: "failed",
              tokensSent: "0",
              ethReceived: { status: "unavailable", reason: "not_confirmed" },
              input: (prepared.transaction as { data: string }).data,
            })
          : observed("permit2_revoke", { approved: { amount: "0", expiration: 0 } }),
    });
    await prepare();
    fireEvent.click(screen.getByRole("button", { name: "Swap TKN for ETH" }));
    expect(
      await screen.findByText(/Any approvals you gave are still in place/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/until it expires/)).toBeNull();
    expect(screen.getByRole("button", { name: "Revoke token approval in wallet" })).toBeEnabled();
    kind = "permit2_revoke";
    fireEvent.click(screen.getByRole("button", { name: "Revoke Permit2 approval in wallet" }));
    await waitFor(() => expect(sentData(wallet)).toHaveLength(2));
    expect(sentData(wallet)[1]).toMatchObject({
      to: PERMIT2,
      data: `0x87517c45${aw(TOKEN)}${aw(ROUTER)}${w(B(0))}${w(B(0))}`,
    });
    expect(
      await screen.findByText(/Confirmed: the approval is now zero/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    // Permit2's is known to be zero now; the token approval is still offered.
    expect(screen.queryByRole("button", { name: "Revoke Permit2 approval in wallet" })).toBeNull();
    expect(screen.getByRole("button", { name: "Revoke token approval in wallet" })).toBeEnabled();
  });
});

describe("SellPanel (fork mode): the balance the server read", () => {
  const TOKENS_10K = "10000000000000000000000";
  const noStatus = () => observed("sell");

  it("shows the balance read at the prepared block, and no full-balance button when it is enough", async () => {
    const prepared = await preparedFor({});
    await mount({ prepared, status: noStatus });
    await prepare();
    expect(screen.getByText("You hold (read at that block)")).toBeInTheDocument();
    expect(screen.getAllByText("25,000 TKN").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("button", { name: /Use full balance/ })).toBeNull();
  });

  it("when the balance is short, offers the exact balance as the amount and sends nothing", async () => {
    const prepared = await preparedFor({ balance: B(TOKENS_10K) });
    const { wallet, urls } = await mount({ prepared, status: noStatus });
    await prepare();
    expect(screen.getByText(/holds fewer tokens than this amount/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Step \d|Swap TKN)/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use full balance (10,000 TKN)" }));
    expect(screen.getByLabelText(/TKN to sell/)).toHaveValue("10000");
    expect(screen.getByText(/Prepare the sell again/)).toBeInTheDocument();
    // Nothing prepared is kept and nothing was asked of the wallet.
    expect(screen.queryByText(/Can be used for about/)).toBeNull();
    expect(sentData(wallet)).toHaveLength(0);
    expect(urls.filter((u) => u.includes("/prepare-sell?"))).toHaveLength(1);
  });

  it("a zero balance gets no full-balance button", async () => {
    const prepared = await preparedFor({ balance: B(0) });
    await mount({ prepared, status: noStatus });
    await prepare();
    expect(screen.getByText(/holds fewer tokens than this amount/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Use full balance/ })).toBeNull();
  });
});

describe("SellPanel swap card: the three steps in plain words", () => {
  const steps = () =>
    within(screen.getByRole("list", { name: "Steps to sell" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent ?? "");

  it("before anything is prepared, lists the approval, the Permit2 approval and the swap as to do", async () => {
    const prepared = await preparedFor({});
    await mount({ prepared, status: () => observed("sell") });
    const s = steps();
    expect(s).toHaveLength(3);
    expect(s[0]).toMatch(/Approve TKN for Permit2 \(to do\)/);
    expect(s[0]).toMatch(/move exactly the TKN you sell/);
    expect(s[1]).toMatch(/Allow the swap router \(to do\)/);
    expect(s[1]).toMatch(/for 30 minutes\. This is an on-chain approval, not a signature/);
    expect(s[2]).toMatch(/Swap TKN for ETH \(to do\)/);
    expect(screen.getByText("Manage approvals (revoke)")).toBeInTheDocument();
  });

  it("with nothing approved, step 1 is next and names the exact amount; after it, Continue prepares again", async () => {
    const prepared = await preparedFor({ tokenAllowance: B(0), permit2Amount: B(0) });
    const { urls } = await mount({
      prepared,
      status: () => observed("token_approval", { approved: { amount: TOKENS_25K } }),
    });
    await prepare();
    expect(steps()[0]).toMatch(/\(next\)/);
    expect(steps()[0]).toMatch(/exactly 25,000 TKN/);
    expect(screen.getByText(/This is an approval, not the sale/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Step 1: Approve 25,000 TKN" }));
    const next = await screen.findByRole(
      "button",
      { name: "Continue to the next step" },
      { timeout: 5000 },
    );
    expect(steps()[0]).toMatch(/\(done\)/);
    expect(steps()[1]).toMatch(/\(next\)/);
    fireEvent.click(next);
    await waitFor(() => expect(urls.filter((u) => u.includes("/prepare-sell?"))).toHaveLength(2));
  });

  it("a wallet-edited approval is not ticked off as done", async () => {
    const prepared = await preparedFor({ tokenAllowance: B(0), permit2Amount: B(0) });
    await mount({
      prepared,
      status: () => observed("token_approval", { approved: { amount: UINT256_MAX.toString() } }),
    });
    await prepare();
    fireEvent.click(screen.getByRole("button", { name: "Step 1: Approve 25,000 TKN" }));
    await screen.findByText(/Confirmed on the chain, but not as prepared/, {}, { timeout: 5000 });
    expect(steps()[0]).toMatch(/\(next\)/);
    expect(steps()[0]).not.toMatch(/\(done\)/);
  });

  it("with every approval in place, the swap is next and the main button is Swap", async () => {
    const prepared = await preparedFor({});
    await mount({ prepared, status: () => observed("sell") });
    await prepare();
    expect(screen.getByText("Ready to swap")).toBeInTheDocument();
    expect(steps()[0]).toMatch(/\(done\)/);
    expect(steps()[1]).toMatch(/\(done\)/);
    expect(steps()[2]).toMatch(/\(next\)/);
    expect(steps()[2]).toMatch(/You get at least .* ETH, or the swap is cancelled/);
    expect(screen.getByRole("button", { name: "Swap TKN for ETH" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /^Step \d/ })).toBeNull();
  });

  it("editing the amount after preparing drops the prepared sell and sends nothing", async () => {
    const prepared = await preparedFor({});
    const { wallet } = await mount({ prepared, status: () => observed("sell") });
    await prepare();
    fireEvent.change(screen.getByLabelText(/TKN to sell/), { target: { value: "24000" } });
    expect(screen.queryByRole("button", { name: "Swap TKN for ETH" })).toBeNull();
    expect(screen.getByRole("button", { name: "Review sell" })).toBeEnabled();
    expect(screen.queryByText(/Can be used for about/)).toBeNull();
    expect(sentData(wallet)).toHaveLength(0);
  });

  it("after an approval confirms, an edited amount loses the done tick until it matches again", async () => {
    const prepared = await preparedFor({ tokenAllowance: B(0), permit2Amount: B(0) });
    const { wallet } = await mount({
      prepared,
      status: () => observed("token_approval", { approved: { amount: TOKENS_25K } }),
    });
    await prepare();
    fireEvent.click(screen.getByRole("button", { name: "Step 1: Approve 25,000 TKN" }));
    await screen.findByRole("button", { name: "Continue to the next step" }, { timeout: 5000 });
    expect(screen.getByText("Press Continue to the next step above.")).toBeInTheDocument();
    expect(steps()[0]).toMatch(/\(done\)/);

    fireEvent.change(screen.getByLabelText(/TKN to sell/), { target: { value: "24000" } });
    expect(steps()[0]).toMatch(/exactly 24,000 TKN/);
    expect(steps().join(" ")).not.toMatch(/\(done\)|\(next\)/);

    fireEvent.change(screen.getByLabelText(/TKN to sell/), { target: { value: "25000" } });
    expect(steps()[0]).toMatch(/exactly 25,000 TKN/);
    expect(steps()[0]).toMatch(/\(done\)/);
    expect(steps()[1]).toMatch(/\(next\)/);
    // Editing sends nothing.
    expect(sentData(wallet)).toHaveLength(1);
  });

  it("a confirmed approval does not ask the page's balances to read again", async () => {
    const prepared = await preparedFor({ tokenAllowance: B(0), permit2Amount: B(0) });
    await mount({
      prepared,
      status: () => observed("token_approval", { approved: { amount: TOKENS_25K } }),
    });
    const announced = vi.fn();
    window.addEventListener(BALANCES_CHANGED_EVENT, announced);
    try {
      await prepare();
      fireEvent.click(screen.getByRole("button", { name: "Step 1: Approve 25,000 TKN" }));
      await screen.findByRole("button", { name: "Continue to the next step" }, { timeout: 5000 });
      expect(announced).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(BALANCES_CHANGED_EVENT, announced);
    }
  });

  it("a confirmed sell asks the page's balances to read again, once", async () => {
    const prepared = await preparedFor({});
    let sent = "";
    const { wallet } = await mount({
      prepared,
      status: () =>
        observed("sell", {
          tokensSent: TOKENS_25K,
          ethReceived: {
            status: "measured",
            wei: "1000",
            balanceChange: "900",
            feePaid: "100",
            l1FeeKnown: true,
          },
          input: sent,
        }),
    });
    const announced = vi.fn();
    window.addEventListener(BALANCES_CHANGED_EVENT, announced);
    try {
      await prepare();
      fireEvent.click(screen.getByRole("button", { name: "Swap TKN for ETH" }));
      await waitFor(() => expect(sentData(wallet)).toHaveLength(1));
      sent = sentData(wallet)[0].data;
      await waitFor(() => expect(announced).toHaveBeenCalledTimes(1), { timeout: 5000 });
      await act(async () => new Promise((r) => setTimeout(r, 50)));
      expect(announced).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(BALANCES_CHANGED_EVENT, announced);
    }
  });
});
