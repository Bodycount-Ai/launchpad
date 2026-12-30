import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT, announce, createFakeWallet, uuid } from "../../../tests/fake-wallet";
import { createWalletController } from "@/lib/wallet/controller";
import type { WalletWindow } from "@/lib/wallet/discovery";
import { TAX_NOTE } from "@/lib/site";
import { WalletContext } from "@/components/wallet/wallet-context";
import { SellPreview } from "./sell-preview";

const TOKEN = "0x" + "ab".repeat(20);
const SELLER = "0x" + "cd".repeat(20);
const SERVER_S = 1_800_000_000;
const policy = {
  maxTaxBps: 500,
  maxSurchargeBps: 0,
  maxPriceImpactBps: 1500,
  warnPriceImpactBps: 300,
  maxAmountInWei: "1000000000000000000",
};
const readiness = {
  balance: "1000000000000000000000",
  tokenAllowanceToPermit2: "1000000000000000000000",
  permit2Allowance: { amount: "1000000000000000000000", expiration: SERVER_S + 3600, nonce: 0 },
  missing: [],
  ready: true,
};
// Shape-only test input, not market data.
const previewed = {
  status: "sell_previewed",
  token: TOKEN,
  side: "sell",
  sender: SELLER,
  block: { number: 1234, hash: "0x" + "00".repeat(32), timestamp: SERVER_S },
  validForSeconds: 15,
  quotedAt: SERVER_S,
  expiresAt: SERVER_S + 15,
  deadline: SERVER_S + 60,
  amountIn: "1000000000000000000000",
  expectedOut: "39000000000000000",
  minReceived: "38610000000000000",
  spotOut: "40000000000000000",
  slippageBps: 100,
  totalShortfallBps: 250,
  priceImpactBps: null,
  fees: { combinedBps: 200, quoteBps: 200, burnBps: 0, surchargeBps: 0 },
  policy,
  warnings: [],
  readiness,
  simulation: {
    control: "reproduced_quote",
    full: "succeeded",
    simulatedOut: "39000000000000000",
    endpoints: 2,
  },
};

function respond(status: number, body: unknown) {
  const fetchedAt = new Date(SERVER_S * 1000 + 500).toISOString();
  const payload = status === 200 ? { data: body, fetchedAt } : body;
  const fn = vi.fn(async () => new Response(JSON.stringify(payload), { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}
const type = (label: RegExp, v: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: v } });
/** The card's one main button, whatever it says now. */
const submit = () =>
  screen.getByRole("button", {
    name: /^(get quote|refresh quote|enter an amount|enter the seller address|getting a quote…)$/i,
  }) as HTMLButtonElement;
const press = async () => {
  await act(async () => {
    fireEvent.click(submit());
  });
};
const fill = () => {
  type(/TST to sell/, "1000");
  type(/Seller address/, SELLER.toUpperCase().replace("0X", "0x"));
};

const controllers: ReturnType<typeof createWalletController>[] = [];
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  controllers.splice(0).forEach((c) => c.dispose());
});

describe("SellPreview", () => {
  it("says quote only, has no sell or approve button, and fetches nothing until pressed", () => {
    const fn = respond(200, previewed);
    render(<SellPreview address={TOKEN} symbol="TST" />);
    expect(screen.getByText(/Quote only\. Nothing can be sold, approved or sent/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^(sell|swap|trade|approve|sign|send|permit)/i }),
    ).toBeNull();
    expect(fn).not.toHaveBeenCalled();
    expect(submit().disabled).toBe(true);
  });

  it("needs an amount and a valid seller address before it can ask", () => {
    const fn = respond(200, previewed);
    render(<SellPreview address={TOKEN} symbol="TST" />);
    type(/TST to sell/, "1000");
    expect(submit().disabled).toBe(true);
    for (const bad of ["0x1234", "0x" + "0".repeat(40), "cd".repeat(20)]) {
      type(/Seller address/, bad);
      expect(submit().disabled).toBe(true);
    }
    type(/Seller address/, SELLER);
    expect(submit().disabled).toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it("sends one GET with exact units, slippage and a lower-case seller, then shows the figures", async () => {
    const fn = respond(200, previewed);
    render(<SellPreview address={TOKEN} symbol="TST" />);
    fill();
    await press();
    await waitFor(() => expect(screen.getByText(/Expected to receive/)).toBeTruthy());
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `/api/tokens/${TOKEN}/sell-preview?amountIn=1000000000000000000000&slippageBps=100&sender=${SELLER}`,
    );
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    // "You sell" and the seller's balance read at the same block (this seller holds exactly it).
    expect(screen.getAllByText("1,000 TST")).toHaveLength(2);
    expect(screen.getByText("Seller holds (read at that block)")).toBeTruthy();
    expect(screen.getByText("0.039 ETH")).toBeTruthy();
    expect(screen.getByText("0.03861 ETH")).toBeTruthy();
    expect(screen.getByText("2.00%")).toBeTruthy();
    expect(screen.getByText("2.50%")).toBeTruthy();
    expect(screen.getByText("Unavailable for sells")).toBeTruthy();
    expect(screen.getByText(/The exact sell was simulated/)).toBeTruthy();
    expect(screen.getByText(TAX_NOTE)).toBeTruthy();
  });

  it("for a seller who is not ready, lists what is missing and says approvals cannot be made here", async () => {
    const notReady = {
      ...previewed,
      readiness: {
        ...readiness,
        missing: ["token_approval_to_permit2", "permit2_allowance"],
        ready: false,
      },
      simulation: { ...previewed.simulation, full: "skipped_not_ready" },
    };
    respond(200, notReady);
    render(<SellPreview address={TOKEN} symbol="TST" />);
    fill();
    await press();
    await waitFor(() => expect(screen.getByText(/could not sell this amount yet/)).toBeTruthy());
    expect(screen.getByText(/has not approved Permit2/)).toBeTruthy();
    expect(screen.getByText(/through Permit2/)).toBeTruthy();
    expect(screen.getByText("Approvals cannot be made from this page.")).toBeTruthy();
    expect(screen.queryByText(/The exact sell was simulated/)).toBeNull();
  });

  it("shows nothing from an answer about another seller", async () => {
    respond(200, { ...previewed, sender: "0x" + "ef".repeat(20) });
    render(<SellPreview address={TOKEN} symbol="TST" />);
    fill();
    await press();
    await waitFor(() =>
      expect(screen.getByText("The answer was not in the expected form.")).toBeTruthy(),
    );
    expect(screen.queryByText(/Expected to receive/)).toBeNull();
  });

  it("shows an unverifiable answer with no figures, and a refusal with the tax note", async () => {
    respond(503, { error: "unverifiable", reason: "simulation_failed", retryAfter: 5 });
    render(<SellPreview address={TOKEN} symbol="TST" />);
    fill();
    await press();
    await waitFor(() => expect(screen.getByText(/Unverified:/)).toBeTruthy());
    expect(screen.queryByText(/Expected to receive/)).toBeNull();
    cleanup();
    const reasons = ["tax_too_high"];
    respond(200, { status: "refused", token: TOKEN, side: "sell", reasons, policy });
    render(<SellPreview address={TOKEN} symbol="TST" />);
    fill();
    await press();
    await waitFor(() => expect(screen.getByText(/refused by the limits/)).toBeTruthy());
    expect(screen.getByText(TAX_NOTE)).toBeTruthy();
  });

  it("copies the connected account into the seller field only when asked, and asks the wallet nothing more", async () => {
    const controller = createWalletController(window as unknown as WalletWindow);
    controllers.push(controller);
    const wallet = createFakeWallet();
    render(
      <WalletContext.Provider value={controller}>
        <SellPreview address={TOKEN} symbol="TST" />
      </WalletContext.Provider>,
    );
    expect(screen.queryByRole("button", { name: "Use connected wallet" })).toBeNull();
    act(() => void announce(window, wallet.provider, { uuid: uuid(), name: "Test Wallet" }));
    const id = controller.getSnapshot().wallets[0]!.id;
    await act(async () => {
      await controller.connect(id);
    });
    const before = wallet.methods().length;
    const seller = screen.getByLabelText(/Seller address/) as HTMLInputElement;
    expect(seller.value).toBe("");
    fireEvent.click(await screen.findByRole("button", { name: "Use connected wallet" }));
    expect(seller.value).toBe(ACCOUNT.toLowerCase());
    expect(wallet.methods().length).toBe(before);
  });
});
