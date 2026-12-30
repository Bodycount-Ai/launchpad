import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FlipButton,
  PrimaryButton,
  SIDE_EVENT,
  SlippageSetting,
  StepList,
  bpsLabel,
  percentTextToBpsText,
  rateText,
} from "./swap-ui";

/** The swap card's shared pieces: display only, no fetch and no wallet. */
afterEach(cleanup);

describe("percentTextToBpsText", () => {
  it.each([
    ["1", "100"],
    ["0.5", "50"],
    ["2.5", "250"],
    ["0.15", "15"],
    [" 3 ", "300"],
    ["10", "1000"],
  ])("%s%% is %s bps", (text, bps) => expect(percentTextToBpsText(text)).toBe(bps));

  it.each(["", "abc", "-1", "1e2", "0.123", "100", "1,5", "0x1"])(
    "%j is not a slippage (empty, so the card refuses it)",
    (text) => expect(percentTextToBpsText(text)).toBe(""),
  );
});

describe("bpsLabel and rateText", () => {
  it("shows basis points as a percentage", () => {
    expect(bpsLabel(100)).toBe("1%");
    expect(bpsLabel(50)).toBe("0.5%");
    expect(bpsLabel(15)).toBe("0.15%");
  });
  it("gives the rate for one unit, and nothing for a zero amount", () => {
    const one = BigInt(10) ** BigInt(18);
    expect(rateText(one / BigInt(10), BigInt(250) * one, "ETH", "TKN", 2)).toBe(
      "1 ETH ≈ 2,500 TKN",
    );
    expect(rateText(BigInt(0), one, "ETH", "TKN", 2)).toBeNull();
  });
});

function Slippage({ max, start = "100" }: { max: number; start?: string }) {
  const [v, setV] = useState(start);
  return (
    <>
      <SlippageSetting value={v} onChange={setV} minBps={10} maxBps={max} />
      <output aria-label="bps">{v}</output>
    </>
  );
}

describe("SlippageSetting", () => {
  it("is folded by default, shows the current value, and opens with an explanation", () => {
    render(<Slippage max={300} />);
    const toggle = screen.getByRole("button", { name: /Max slippage/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("1%");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/it is cancelled instead of going through\. 0\.1% to 3%/)).toBeTruthy();
  });

  it("offers only choices inside the allowed range, and a choice sets the value", () => {
    render(<Slippage max={300} />);
    fireEvent.click(screen.getByRole("button", { name: /Max slippage/ }));
    expect(screen.getByRole("button", { name: "1%" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "3%" }));
    expect(screen.getByLabelText("bps")).toHaveTextContent("300");
  });

  it("drops a choice above the maximum", () => {
    render(<Slippage max={100} />);
    fireEvent.click(screen.getByRole("button", { name: /Max slippage/ }));
    expect(screen.queryByRole("button", { name: "3%" })).toBeNull();
  });

  it("turns a typed percentage into basis points, and flags one outside the range", () => {
    render(<Slippage max={300} />);
    fireEvent.click(screen.getByRole("button", { name: /Max slippage/ }));
    const custom = screen.getByLabelText(/Custom slippage/);
    fireEvent.change(custom, { target: { value: "2.5" } });
    expect(screen.getByLabelText("bps")).toHaveTextContent("250");
    expect(custom).toHaveAttribute("aria-invalid", "false");
    fireEvent.change(custom, { target: { value: "5" } });
    expect(screen.getByLabelText("bps")).toHaveTextContent("500");
    expect(custom).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Choose between 0.1% and 3%.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Max slippage/ })).toHaveTextContent(
      "Check slippage",
    );
  });
});

describe("StepList", () => {
  it("marks each step done, next or to do in words, and the next one as the current step", () => {
    render(
      <StepList
        steps={[
          { title: "One", detail: "first", state: "done" },
          { title: "Two", detail: "second", state: "current" },
          { title: "Three", detail: "third", state: "todo" },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual([
      "✓One (done)first",
      "2Two (next)second",
      "3Three (to do)third",
    ]);
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(items[0]).not.toHaveAttribute("aria-current");
  });
});

describe("FlipButton and PrimaryButton", () => {
  it("the arrow asks the buy and sell box for the other side, and does nothing else", () => {
    const heard = vi.fn();
    window.addEventListener(SIDE_EVENT, heard);
    render(<FlipButton to="sell" symbol="TKN" />);
    fireEvent.click(screen.getByRole("button", { name: "Switch to selling TKN for ETH" }));
    window.removeEventListener(SIDE_EVENT, heard);
    expect(heard).toHaveBeenCalledTimes(1);
    expect((heard.mock.calls[0][0] as CustomEvent).detail).toBe("sell");
  });

  it("a busy main button cannot be pressed and says it is busy", () => {
    const pressed = vi.fn();
    render(
      <PrimaryButton busy onClick={pressed}>
        Waiting
      </PrimaryButton>,
    );
    const b = screen.getByRole("button", { name: "Waiting" });
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute("aria-busy", "true");
    fireEvent.click(b);
    expect(pressed).not.toHaveBeenCalled();
  });
});
