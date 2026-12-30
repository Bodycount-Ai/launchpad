import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Disclaimer } from "./disclaimer";

describe("<Disclaimer />", () => {
  it("never claims to be an official Clanker product", () => {
    const { container } = render(<Disclaimer />);
    expect(container.textContent).not.toMatch(/official|operated by clanker|endorsed/i);
  });

  it("warns that this is not financial advice and that taxes exist", () => {
    render(<Disclaimer />);
    expect(screen.getByText(/not financial advice/i)).toBeInTheDocument();
    expect(screen.getByText(/buy and sell taxes/i)).toBeInTheDocument();
  });
});
