import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Lineup, type LineupCoin } from "./lineup";

const coin = (over: Partial<LineupCoin> = {}): LineupCoin => ({
  address: "0x1111111111111111111111111111111111111111",
  name: "Velvet Rope",
  symbol: "ROPE",
  imageUrl: null,
  holders: 412,
  marketCapUsd: 48_200,
  change24hPercent: 22.3,
  tax: { buyPercent: 1, sellPercent: 1 },
  warnings: [],
  ...over,
});

describe("Lineup", () => {
  it("shows one coin with its body count, ticker, change, market cap, tax and warnings", () => {
    render(<Lineup coins={[coin()]} />);
    expect(screen.getByRole("heading", { level: 2, name: "ROPE" })).toBeInTheDocument();
    expect(screen.getByText("412 bodies and counting.")).toBeInTheDocument();
    expect(screen.getByText("+22.30%")).toBeInTheDocument();
    expect(screen.getByText("$48.20K market cap")).toBeInTheDocument();
    expect(screen.getByText(/Tax buy 1% · sell 1%/)).toBeInTheDocument();
    expect(screen.getByText(/no warning tags returned/)).toBeInTheDocument();
    expect(screen.getByText(/not the total cost of a trade/)).toBeInTheDocument();
  });

  it("Smash opens the coin on Uniswap in a new tab and the picture opens its page", () => {
    render(<Lineup coins={[coin()]} />);
    const smash = screen.getByRole("link", { name: /^Smash →/ });
    expect(smash).toHaveAttribute(
      "href",
      "https://app.uniswap.org/swap?chain=base&inputCurrency=ETH&outputCurrency=0x1111111111111111111111111111111111111111",
    );
    expect(smash).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("link", { name: /for its chart and holders/ })).toHaveAttribute(
      "href",
      "/token/0x1111111111111111111111111111111111111111",
    );
  });

  it("Nope moves to the next coin, then to the end of the lineup, and Start again goes back", () => {
    render(<Lineup coins={[coin(), coin({ symbol: "CAP", name: "Nightcap", holders: 7 })]} />);
    fireEvent.click(screen.getByRole("button", { name: "← Nope" }));
    expect(screen.getByRole("heading", { level: 2, name: "CAP" })).toBeInTheDocument();
    expect(screen.getByText("2/2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "← Nope" }));
    expect(screen.getByRole("heading", { level: 2, name: "That's everyone" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
    expect(screen.getByRole("heading", { level: 2, name: "ROPE" })).toBeInTheDocument();
  });

  it("never invents figures: unreported values show as unavailable", () => {
    render(
      <Lineup
        coins={[
          coin({
            holders: null,
            marketCapUsd: null,
            change24hPercent: null,
            tax: null,
            warnings: null,
          }),
        ]}
      />,
    );
    expect(screen.getByText("Body count not reported yet.")).toBeInTheDocument();
    expect(screen.getByText("Market cap unavailable")).toBeInTheDocument();
    expect(screen.getByText(/Tax not reported/)).toBeInTheDocument();
    expect(screen.getByText(/warnings unavailable/)).toBeInTheDocument();
  });

  it("shows no picture when the coin has no logo, and a zero count invites body #1", () => {
    const { container } = render(<Lineup coins={[coin({ holders: 0 })]} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Nobody's touched this one yet. Be body #1.")).toBeInTheDocument();
  });

  it("an empty lineup shows the end screen", () => {
    render(<Lineup coins={[]} />);
    expect(screen.getByRole("link", { name: "Drop one" })).toHaveAttribute("href", "/launch");
  });
});
