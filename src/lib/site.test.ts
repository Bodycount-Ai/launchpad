import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BASE_CHAIN_ID, DISCLAIMER, SITE, TAX_NOTE } from "./site";

describe("site constants", () => {
  it("targets Base mainnet only", () => {
    expect(BASE_CHAIN_ID).toBe(8453);
  });

  it("names Bodycount AI and carries the risk line", () => {
    expect(SITE.name).toBe("Bodycount AI");
    expect(DISCLAIMER.risk.toLowerCase()).toContain("not financial advice");
  });

  it("describes tax as creator-set, including Clanker's own fee, excluding the sniper fee, slippage and gas, and never as the total cost", () => {
    const note = TAX_NOTE.toLowerCase();
    expect(note).toContain("set by the token's creator");
    expect(note).toContain("including clanker's own fee");
    expect(note).toContain("anti-snipe");
    expect(note).toContain("slippage");
    expect(note).toContain("gas");
    expect(note).toContain("not the total cost");
    expect(note).not.toMatch(/\ball-in\b|\btrading cost\b/);
  });

  it("explains that the effective buy tax in a preview includes the anti-snipe surcharge when it is non-zero", () => {
    const note = TAX_NOTE.toLowerCase();
    expect(note).toContain("effective buy tax");
    expect(note).toContain("includes the anti-snipe surcharge whenever that is non-zero");
    // the creator-set rate on its own still excludes the launch-time fee
    expect(note).toContain("does not include the launch-time anti-snipe fee");
  });

  it("the docs and the TokenTax comment agree with TAX_NOTE: no claim that the Clanker fee is excluded, and the API-field uncertainty is kept", () => {
    // The docs folder is not in every copy of the code, so only the files present are checked.
    const files = ["docs/SECURITY.md", "docs/ARCHITECTURE.md", "src/server/providers/types.ts"];
    for (const f of files.filter((p) => existsSync(p))) {
      const text = readFileSync(f, "utf8").replace(/\s+/g, " ");
      // The old claim: the displayed tax "excludes ... the protocol fee" / "does not include ... protocol fee".
      expect(text, f).not.toMatch(/excludes the (launch-time )?anti-snipe fee, the protocol fee/i);
      expect(text, f).not.toMatch(/does not include[^.]*protocol fee/i);
    }
    for (const f of ["docs/SECURITY.md", "src/server/providers/types.ts"].filter((p) =>
      existsSync(p),
    )) {
      const text = readFileSync(f, "utf8").replace(/\s+/g, " ");
      expect(text, f).toMatch(/including Clanker's own fee/);
      expect(text, f).toMatch(/not verified/);
    }
  });
});
