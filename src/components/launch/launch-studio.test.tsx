import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/wallet/wallet-context", () => ({
  useWallet: () => ({
    snapshot: { phase: "disconnected", account: null, chainId: null, network: null, wallets: [] },
    controller: {},
  }),
}));
vi.mock("@/components/wallet/wallet-button", () => ({
  WalletButton: () => <button type="button">Connect wallet</button>,
}));
vi.mock("@/components/solana/solana-launch-panel", () => ({
  SolanaLaunchPanel: () => <div>Solana launch panel</div>,
}));

import { LaunchStudio } from "./launch-studio";

describe("launch form", () => {
  it("shows the name, ticker and every social on Solana from the start", () => {
    render(<LaunchStudio mode={null} chain="solana" solanaFeeLevels={[1, 2, 3, 4, 5]} />);
    for (const label of ["Name", "Ticker", "Website", "X", "Telegram", "GitHub"]) {
      expect(screen.getByLabelText(label)).toBeVisible();
    }
    expect(screen.queryByText("I'll write it myself")).toBeNull();
  });

  it("shows the socials on Base from the start too, without GitHub", () => {
    render(<LaunchStudio mode={null} />);
    for (const label of ["Name", "Ticker", "Website", "X", "Telegram"]) {
      expect(screen.getByLabelText(label)).toBeVisible();
    }
    expect(screen.queryByLabelText("GitHub")).toBeNull();
  });
});
