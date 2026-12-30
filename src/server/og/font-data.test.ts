import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { OG_FONT_BASE64 } from "./font-data";

describe("built-in share-card fonts", () => {
  it("match the files in assets/og-fonts (run scripts/embed-og-fonts.mjs after changing one)", () => {
    const files = ["anton-400.woff", "inter-500.woff", "inter-700.woff", "inter-800.woff"];
    expect(Object.keys(OG_FONT_BASE64).sort()).toEqual(files);
    for (const f of files) {
      const onDisk = readFileSync(join(process.cwd(), "assets", "og-fonts", f)).toString("base64");
      expect(OG_FONT_BASE64[f]).toBe(onDisk);
    }
  });
});
