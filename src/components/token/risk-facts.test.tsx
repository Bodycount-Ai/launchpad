import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TAX_NOTE, WARNING_TAGS_DOCS_URL } from "@/lib/site";
import { safeExternalUrl } from "@/lib/safe-url";
import { TaxFacts, WarningFacts } from "./risk-facts";

const tax = (buy: number, sell: number) => ({ buyPercent: buy, sellPercent: sell });

describe("TaxFacts", () => {
  it("shows the rates, what they are and the tax note", () => {
    const { container } = render(
      <TaxFacts token={{ launchType: "clanker_tax", tax: tax(3, 4) }} />,
    );
    expect(screen.getByText("Buy 3% · Sell 4%")).toBeInTheDocument();
    expect(
      screen.getByText(/set by the token's creator and read from the data source/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Clanker documents 1% to 10%/)).toBeInTheDocument();
    expect(screen.getByText(TAX_NOTE)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/outside that range/);
  });
  it("states plainly when a rate is outside the documented range, and still shows it", () => {
    render(<TaxFacts token={{ launchType: "clanker_tax", tax: tax(0.5, 4) }} />);
    expect(screen.getByText("Buy 0.5% · Sell 4%")).toBeInTheDocument();
    expect(
      screen.getByText(/buy rate \(0\.5%\) is outside that range; shown as the source reports it/),
    ).toBeInTheDocument();
  });
  it("names both sides when both are outside", () => {
    render(<TaxFacts token={{ launchType: "clanker_tax", tax: tax(20, 0) }} />);
    expect(screen.getByText(/buy \(20%\) and sell \(0%\) rates are outside/)).toBeInTheDocument();
  });
  it("a v5 token with no tax data says missing, never 'no tax'", () => {
    const { container } = render(<TaxFacts token={{ launchType: "clanker_tax", tax: null }} />);
    expect(screen.getByText("Tax not reported")).toBeInTheDocument();
    expect(screen.getByText(/no usable tax figures for this v5 token/)).toBeInTheDocument();
    expect(screen.getByText(/not the same as no tax/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Buy \d/);
    expect(screen.getByText(TAX_NOTE)).toBeInTheDocument();
  });
  it("an older launch type says the source reports tax for v5 only, and shows the type as text", () => {
    render(<TaxFacts token={{ launchType: "clanker_v4", tax: null }} />);
    expect(screen.getByText(/v5 \(clanker_tax\) tokens only/)).toBeInTheDocument();
    expect(screen.getByText("clanker_v4")).toBeInTheDocument();
    expect(screen.getByText(/does not mean it has no tax/)).toBeInTheDocument();
  });
  it("renders a hostile launch type as inert text", () => {
    const { container } = render(
      <TaxFacts token={{ launchType: "<img src=x onerror=alert(1)>", tax: null }} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
  it("an empty launch type reads as not reported", () => {
    render(<TaxFacts token={{ launchType: "", tax: null }} />);
    expect(screen.getByText("not reported")).toBeInTheDocument();
  });
});

describe("WarningFacts", () => {
  it("lists each documented tag with its meaning", () => {
    render(<WarningFacts warnings={["UNUSUAL_POSITIONS", "UNUSUAL_TICK"]} />);
    expect(screen.getByText("UNUSUAL_POSITIONS")).toBeInTheDocument();
    expect(
      screen.getByText("The pool setup doesn't match a standard configuration."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("The starting price doesn't match a standard launch."),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });
  it("shows an unknown tag as reported with an honest 'no description'", () => {
    render(<WarningFacts warnings={["BRAND_NEW_TAG"]} />);
    expect(screen.getByText("BRAND_NEW_TAG")).toBeInTheDocument();
    expect(
      screen.getByText(/No description: this tag is not in the Clanker documentation/),
    ).toBeInTheDocument();
  });
  it("no tags returned is not a statement of safety", () => {
    render(<WarningFacts warnings={[]} />);
    expect(screen.getByText("No warning tags returned")).toBeInTheDocument();
    expect(screen.getByText(/not guaranteed to be safe/)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Warning tags" })).toBeNull();
  });
  it("unreported warnings are unavailable and not the same as none", () => {
    render(<WarningFacts warnings={null} />);
    expect(screen.getByText("Warnings unavailable")).toBeInTheDocument();
    expect(screen.getByText(/not the same as no warnings/)).toBeInTheDocument();
    expect(screen.queryByText("No warning tags returned")).toBeNull();
  });
  it("adds no score or verdict, and says so", () => {
    const { container } = render(<WarningFacts warnings={["UNUSUAL_TICK"]} />);
    expect(
      screen.getByText(/adds no score and does not rate tokens as safe or unsafe/),
    ).toBeInTheDocument();
    expect(container.textContent).not.toMatch(
      /\b(risk score|high risk|low risk|avoid|buy now|sell now|recommend)/i,
    );
  });
  it("the one external link is the fixed documentation page, new tab, no opener or referrer", () => {
    render(<WarningFacts warnings={[]} />);
    const link = screen.getByRole("link", { name: /warning tag documentation/ });
    expect(link).toHaveAttribute("href", WARNING_TAGS_DOCS_URL);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("target", "_blank");
    expect(safeExternalUrl(WARNING_TAGS_DOCS_URL)).toBe(WARNING_TAGS_DOCS_URL);
  });
  it("renders a hostile tag as inert text and a long tag cannot widen the page (wrapping classes)", () => {
    const { container } = render(
      <WarningFacts warnings={["<script>alert(1)</script>", "A".repeat(50)]} />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("[style]")).toBeNull();
    expect(container.querySelector("li span")?.className).toMatch(/max-w-full/);
    expect(container.querySelector("li span")?.className).toMatch(/break-all/);
  });
});
