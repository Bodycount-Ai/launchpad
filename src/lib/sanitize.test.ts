import { describe, expect, it } from "vitest";
import { hasHiddenCharacters, sanitizeDisplayText } from "./sanitize";

const cp = (...codes: number[]) => String.fromCodePoint(...codes);
const hex = (s: string) => [...s].map((c) => c.codePointAt(0)!.toString(16));

describe("sanitizeDisplayText: preserves legitimate text", () => {
  it("leaves ordinary text, emoji and non-Latin scripts alone", () => {
    expect(sanitizeDisplayText("Happy Christmas 🎄")).toBe("Happy Christmas 🎄");
    expect(sanitizeDisplayText("日本語トークン")).toBe("日本語トークン");
    expect(sanitizeDisplayText("Ελληνικά العربية")).toBe("Ελληνικά العربية");
  });

  it("keeps a zero-width joiner inside an emoji sequence", () => {
    const family = cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
    expect(sanitizeDisplayText(family)).toBe(family);
  });

  it("keeps a zero-width non-joiner between Persian letters", () => {
    const persian = cp(0x645, 0x6cc, 0x200c, 0x62e, 0x648, 0x627, 0x647, 0x645);
    expect(sanitizeDisplayText(persian)).toBe(persian);
  });

  it("keeps emoji presentation selectors after emoji and in keycap sequences", () => {
    const heart = cp(0x2764, 0xfe0f);
    const keycap = cp(0x31, 0xfe0f, 0x20e3);
    expect(sanitizeDisplayText(heart)).toBe(heart);
    expect(sanitizeDisplayText(keycap)).toBe(keycap);
  });
});

describe("sanitizeDisplayText: removes spoofing characters", () => {
  // Every one of these survived the first version of this function.
  it.each([
    ["zero-width space", [0x200b]],
    ["word joiner", [0x2060]],
    ["invisible times", [0x2062]],
    ["soft hyphen", [0x00ad]],
    ["combining grapheme joiner", [0x034f]],
    ["Hangul filler", [0x3164]],
    ["halfwidth Hangul filler", [0xffa0]],
    ["Khmer inherent vowel", [0x17b4]],
    ["Mongolian vowel separator", [0x180e]],
    ["tag characters", [0xe0041, 0xe0042]],
    ["BOM / zero-width no-break space", [0xfeff]],
    ["right-to-left override", [0x202e]],
    ["bidi isolates", [0x2066, 0x2069]],
    ["left-to-right mark", [0x200e]],
    ["interlinear annotation", [0xfff9]],
  ])("%s inside a name is removed", (_label, codes) => {
    expect(sanitizeDisplayText(`USD${cp(...codes)}C`)).toBe("USDC");
  });

  it("removes a joiner or variation selector when it touches an ASCII character", () => {
    expect(sanitizeDisplayText(`USD${cp(0x200d)}C`)).toBe("USDC");
    expect(sanitizeDisplayText(`USD${cp(0x200c)}C`)).toBe("USDC");
    expect(sanitizeDisplayText(`USD${cp(0xfe0f)}C`)).toBe("USDC");
    expect(sanitizeDisplayText(`USD${cp(0xe0100)}C`)).toBe("USDC");
    expect(sanitizeDisplayText(`${cp(0x200d)}USDC${cp(0x200d)}`)).toBe("USDC");
  });

  it("makes a spoofed name equal to the genuine one", () => {
    const spoof = `U${cp(0x200b)}S${cp(0x2060)}D${cp(0x3164)}C`;
    expect(sanitizeDisplayText(spoof)).toBe("USDC");
  });

  it("removes control characters and collapses whitespace", () => {
    const messy = `  a${cp(0, 7, 0x1b, 0x7f, 0x85)}b \n\t c${cp(0xa0, 0x2003)}d   `;
    expect(sanitizeDisplayText(messy)).toBe("ab c d");
  });

  it("is idempotent", () => {
    const messy = `a${cp(0x202e, 0x200b)}b${cp(0x1f468, 0x200d, 0x1f469)}`;
    const once = sanitizeDisplayText(messy);
    expect(sanitizeDisplayText(once)).toBe(once);
  });
});

describe("sanitizeDisplayText: documented limits", () => {
  it("does NOT detect homoglyphs: a Cyrillic letter stays (the UI must show the address)", () => {
    expect(hex(sanitizeDisplayText(`${cp(0x430)}ave`))).toEqual(["430", "61", "76", "65"]);
  });

  it("is not an HTML sanitiser: markup stays inert text for React to escape", () => {
    expect(sanitizeDisplayText("<img src=x onerror=alert(1)>")).toBe(
      "<img src=x onerror=alert(1)>",
    );
  });
});

describe("sanitizeDisplayText: truncation", () => {
  it("never splits a surrogate pair, whatever the cut position", () => {
    const text = "😀".repeat(30);
    for (let max = 1; max <= 30; max++) {
      const out = sanitizeDisplayText(text, max);
      expect(() => encodeURIComponent(out), `max=${max}`).not.toThrow();
      expect([...out].filter((c) => c === "😀").length).toBe(max === 30 ? 30 : max - 1);
    }
  });

  it("counts and cuts whole grapheme clusters, so a ZWJ emoji sequence is never split", () => {
    const family = cp(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);
    const three = `${family}${family}${family}`;
    expect(sanitizeDisplayText(three, 3)).toBe(three); // exactly 3 clusters: fits
    expect(sanitizeDisplayText(three, 2)).toBe(`${family}\u2026`); // 1 whole cluster + ellipsis
  });

  it("bounds length and handles non-strings", () => {
    const out = sanitizeDisplayText("x".repeat(500), 50);
    expect([...out]).toHaveLength(50);
    expect(out.endsWith("…")).toBe(true);
    expect(sanitizeDisplayText(null)).toBe("");
    expect(sanitizeDisplayText(42)).toBe("");
  });
});

describe("hasHiddenCharacters", () => {
  it("flags control, bidi, invisible, joiner and variation-selector characters", () => {
    for (const code of [0, 0x85, 0x200b, 0x202e, 0x200d, 0x200c, 0xfe0f, 0xe0041, 0x3164]) {
      expect(hasHiddenCharacters(`a${cp(code)}b`), code.toString(16)).toBe(true);
    }
  });
  it("accepts ordinary text, spaces, tabs and emoji", () => {
    expect(hasHiddenCharacters("hello world\tfoo 🎄 日本")).toBe(false);
  });
});
