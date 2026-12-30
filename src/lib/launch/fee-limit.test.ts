import { describe, expect, it } from "vitest";
import { launchFeeTooHighText } from "./fee-limit";
import { MAX_LAUNCH_VALUE_WEI } from "./pinned";

describe("launch fee limit", () => {
  it("is 0.000134 ETH, about $0.20", () => {
    expect(MAX_LAUNCH_VALUE_WEI).toBe(BigInt("134000000000000"));
  });
  it("names the fee Clanker asks for and the limit", () => {
    const text = launchFeeTooHighText("1000000000000000");
    expect(text).toContain("0.001 ETH");
    expect(text).toContain("0.000134 ETH (about $0.20)");
    expect(text).toContain("Nothing was sent");
  });
  it("never shows an unreadable detail", () => {
    expect(launchFeeTooHighText("0x<b>")).toContain("more than that");
  });
});
