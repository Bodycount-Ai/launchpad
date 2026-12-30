import { describe, expect, it } from "vitest";
import {
  bodiesText,
  cardInitial,
  cardText,
  cardTicker,
  clickerDigits,
  coinCaption,
  tickerFontSize,
} from "./share-card";

describe("share card text", () => {
  it("pads the clicker to five windows and grows for bigger counts", () => {
    expect(clickerDigits(7973)).toEqual(["0", "7", "9", "7", "3"]);
    expect(clickerDigits(0)).toEqual(["0", "0", "0", "0", "0"]);
    expect(clickerDigits(123456)).toHaveLength(6);
    expect(clickerDigits(1_234_567).join("")).toBe("1234567");
    expect(clickerDigits(50_000_000).join("")).toBe("9999999");
  });

  it("shows dashes when there is no body count yet", () => {
    expect(clickerDigits(null)).toEqual(["–", "–", "–", "–", "–"]);
    expect(clickerDigits(Number.NaN)).toHaveLength(5);
    expect(clickerDigits(-3)[0]).toBe("–");
  });

  it("builds the ticker from the symbol, then the name, then COIN", () => {
    expect(cardTicker("KellyClaude", "KellyClaude")).toBe("$KELLYCLAUDE");
    expect(cardTicker("$rot", "Brain")).toBe("$ROT");
    expect(cardTicker("🔥🔥", "Fire coin")).toBe("$FIRE COIN");
    expect(cardTicker("🔥", "🚀")).toBe("$COIN");
    expect(cardTicker("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "x")).toBe("$ABCDEFGHIJKLMNO…");
  });

  it("drops letters the card fonts can't draw and cuts long text", () => {
    expect(cardText("  Kelly   🦞 Claude ", 30)).toBe("Kelly Claude");
    expect(cardText("中文 coin", 30)).toBe("coin");
    expect(cardText("A very long coin name indeed", 10)).toBe("A very lo…");
    expect(cardText(null, 10)).toBe("");
  });

  it("shrinks long tickers to fit, within limits", () => {
    expect(tickerFontSize("$KELLYCLAUDE", 552, 78, 44)).toBe(78);
    expect(tickerFontSize("$ABCDEFGHIJKLMNOP", 552, 78, 44)).toBeLessThan(78);
    expect(tickerFontSize("$ABCDEFGHIJKLMNOPQRSTUVWXYZ", 552, 78, 44)).toBe(44);
  });

  it("words the caption for a count, one body, none and no count", () => {
    expect(coinCaption(7973).lines[0]).toBe("7,973 bodies clicked in, and");
    expect(coinCaption(7973).lines[1]).toBe("the line still goes round the block.");
    expect(coinCaption(1).lines[0]).toBe("1 body clicked in, and");
    expect(coinCaption(42).lines[1]).toBe("the night's only getting started.");
    expect(coinCaption(0).lines[0]).toBe("Nobody's in yet.");
    expect(coinCaption(null).kicker).toBe("THE DOOR JUST OPENED");
    expect(bodiesText(2)).toBe("2 bodies");
  });

  it("takes the lineup initial from the first letter or digit", () => {
    expect(cardInitial("staffa", "staffa")).toBe("S");
    expect(cardInitial("🔥9lives", "x")).toBe("9");
    expect(cardInitial("🔥", "🚀")).toBe("?");
  });
});
