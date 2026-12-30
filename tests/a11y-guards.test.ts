/**
 * Small accessibility tripwires over the real source tree (not a full audit; see docs/SECURITY.md
 * and docs/ARCHITECTURE.md for what was and was not tested).
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { ROOT, read, rel, sourceFiles } from "./guards";

const channel = (c: number) => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16)));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

const css = read(join(ROOT, "src/app/globals.css"));
const muted = /--color-muted:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1];
const pageBg = /body\s*{[^}]*background:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1];

describe("small-text contrast (WCAG AA is 4.5:1)", () => {
  it("the contrast helper is right (white on black is 21:1)", () => {
    expect(contrast("#ffffff", "#000000")).toBeCloseTo(21, 1);
    expect(contrast("#71717a", "#09090b")).toBeLessThan(4.5); // the old text-zinc-500
  });
  it("the muted text colour meets AA on the page background and on zinc-900 surfaces", () => {
    expect(muted).toBeTruthy();
    expect(pageBg).toBeTruthy();
    expect(contrast(muted!, pageBg!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(muted!, "#18181b")).toBeGreaterThanOrEqual(4.5);
  });
  it("no UI file uses a mid-grey text colour (500 to 700 shades fail AA on this dark background; 800 and 900 are only used on light chips)", () => {
    const bad = sourceFiles()
      .filter((f) => /\.tsx$/.test(f) && !/\.test\./.test(f))
      .filter((f) => /\btext-(zinc|gray|slate|neutral|stone)-[5-7]00\b/.test(read(f)))
      .map(rel);
    expect(bad).toEqual([]);
  });
});
