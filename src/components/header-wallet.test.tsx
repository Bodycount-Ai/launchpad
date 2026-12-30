import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ path: "/" as string | null }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path }));
vi.mock("@/components/wallet/wallet-button", () => ({
  WalletButton: () => <button type="button">Base wallet</button>,
}));
const sol = vi.hoisted(() => ({
  snapshot: { account: null, wallet: null, wallets: [], phase: "idle" } as Record<string, unknown>,
}));
vi.mock("@/components/solana/solana-wallet", () => ({
  useSolanaWallet: () => ({ snapshot: sol.snapshot, store: { connect: vi.fn() } }),
}));

import { HeaderWallet, isSolanaOnlyPath } from "./header-wallet";

describe("header wallet", () => {
  beforeEach(() => {
    nav.path = "/";
    sol.snapshot = { account: null, wallet: null, wallets: [], phase: "idle" };
  });

  it("knows the Solana-only pages", () => {
    for (const p of ["/solana", "/solana-setup", "/launch/solana", "/solana/"]) {
      expect(isSolanaOnlyPath(p)).toBe(true);
    }
    for (const p of ["/", "/launch", "/creator", "/most-wanted", "/solanax", "/token/0x1", null]) {
      expect(isSolanaOnlyPath(p)).toBe(false);
    }
  });

  it("keeps the Base wallet and label on Base pages", () => {
    render(<HeaderWallet forkChainId={null} mainnetTrading />);
    expect(screen.getByText("Base wallet")).toBeInTheDocument();
    expect(screen.getByText("Base · live")).toBeInTheDocument();
  });

  it("never starts the Base wallet on a Solana page and shows the Solana wallet instead", () => {
    nav.path = "/solana-setup";
    sol.snapshot = {
      account: { address: "44cTXNBEtCYySnMS1ZaeoXXR8JjvyomALxYvfQDHKD5s" },
      wallet: { name: "Phantom" },
      wallets: [{ name: "Phantom" }],
      phase: "connected",
    };
    render(<HeaderWallet forkChainId={null} mainnetTrading />);
    expect(screen.queryByText("Base wallet")).not.toBeInTheDocument();
    expect(screen.queryByText(/Base ·/)).not.toBeInTheDocument();
    expect(screen.getByText("Solana")).toBeInTheDocument();
    expect(screen.getByText(/Phantom · 44cT…KD5s/)).toBeInTheDocument();
  });

  it("offers to connect the Solana wallet on a Solana page when one is in the browser", () => {
    nav.path = "/launch/solana";
    sol.snapshot = { account: null, wallet: null, wallets: [{ name: "Phantom" }], phase: "idle" };
    render(<HeaderWallet forkChainId={null} mainnetTrading={false} />);
    expect(screen.getByRole("button", { name: "Connect Phantom" })).toBeInTheDocument();
  });
});
