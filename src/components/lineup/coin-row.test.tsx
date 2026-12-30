import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CoinRow } from "./coin-row";
import { PosterHeader } from "./poster-header";

const token = {
  address: "0x1111111111111111111111111111111111111111",
  name: "Velvet Rope",
  symbol: "ROPE",
  imageUrl: null,
  tax: { buyPercent: 1, sellPercent: 1 },
  warnings: [] as string[],
};

describe("CoinRow", () => {
  it("links to the coin page and shows its body count, tax and warnings", () => {
    render(<CoinRow token={token} holders={412} rank={1} top launchedHere />);
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", `/token/${token.address}`);
    expect(link).toHaveTextContent("412");
    expect(link).toHaveTextContent("bodies");
    expect(link).toHaveTextContent("No warning tags");
    expect(link).toHaveTextContent("Launched on Bodycount");
    expect(link).toHaveTextContent(/^1/);
  });

  it("says plainly when a coin has no body count yet, instead of showing zero", () => {
    render(<CoinRow token={{ ...token, warnings: null }} holders={null} />);
    const link = screen.getByRole("link");
    expect(link).toHaveTextContent("New");
    expect(link).toHaveTextContent("no count yet");
    expect(link).not.toHaveTextContent("bodies");
    expect(link).toHaveTextContent("Warnings unavailable");
  });
});

describe("PosterHeader", () => {
  it("renders the page title as the one h1 with its kicker and intro", () => {
    render(
      <PosterHeader kicker="Born on Bodycount" title="Launched here">
        <p>Newest first.</p>
      </PosterHeader>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Launched here" })).toBeInTheDocument();
    expect(screen.getByText("Born on Bodycount")).toBeInTheDocument();
    expect(screen.getByText("Newest first.")).toBeInTheDocument();
  });
});
