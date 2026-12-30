import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TradeTabs, TradingNotLive } from "./trade-tabs";

afterEach(cleanup);

function setup() {
  render(
    <TradeTabs
      buy={
        <label>
          Buy amount
          <input />
        </label>
      }
      sell={
        <label>
          Sell amount
          <input />
        </label>
      }
    />,
  );
  return {
    buyTab: screen.getByRole("tab", { name: "Smash" }),
    sellTab: screen.getByRole("tab", { name: "Ghost it" }),
  };
}

describe("TradeTabs", () => {
  it("opens on Sell when the page address ends in #sell, and on Buy for #buy", () => {
    window.location.hash = "#sell";
    const { sellTab } = setup();
    expect(sellTab).toHaveAttribute("aria-selected", "true");
    window.location.hash = "#buy";
    fireEvent(window, new HashChangeEvent("hashchange"));
    expect(screen.getByRole("tab", { name: "Smash" })).toHaveAttribute("aria-selected", "true");
    window.location.hash = "";
  });

  it("opens on Buy, with the sell side mounted but hidden", () => {
    const { buyTab, sellTab } = setup();
    expect(buyTab).toHaveAttribute("aria-selected", "true");
    expect(sellTab).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tabpanel", { name: "Smash" })).toBeVisible();
    expect(screen.getByLabelText("Sell amount")).not.toBeVisible();
  });

  it("switches to Sell on a click and keeps what was typed on the buy side", () => {
    const { sellTab, buyTab } = setup();
    fireEvent.change(screen.getByLabelText("Buy amount"), { target: { value: "0.1" } });
    fireEvent.click(sellTab);
    expect(sellTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Ghost it" })).toBeVisible();
    expect(screen.getByLabelText("Buy amount")).not.toBeVisible();
    fireEvent.click(buyTab);
    expect(screen.getByLabelText("Buy amount")).toHaveValue("0.1");
  });

  it("moves between the two sides with the arrow keys, Home and End", () => {
    const { buyTab, sellTab } = setup();
    fireEvent.keyDown(buyTab, { key: "ArrowRight" });
    expect(sellTab).toHaveAttribute("aria-selected", "true");
    expect(sellTab).toHaveFocus();
    fireEvent.keyDown(sellTab, { key: "Home" });
    expect(buyTab).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(buyTab, { key: "End" });
    expect(sellTab).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(sellTab, { key: "ArrowLeft" });
    expect(buyTab).toHaveAttribute("aria-selected", "true");
  });
});

describe("TradingNotLive", () => {
  it.each(["buy", "sell"] as const)("shows a disabled %s button that explains why", (side) => {
    render(<TradingNotLive side={side} symbol="TT" />);
    const button = screen.getByRole("button", {
      name: `${side === "buy" ? "Smash" : "Ghost it"} TT`,
    });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Trading is switched off on this server/);
    expect(button).toHaveAccessibleDescription(/nothing can be sent on Base/);
  });
});
