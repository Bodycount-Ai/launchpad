/**
 * Clean untrusted display text (token names, symbols, descriptions) before showing it.
 *
 * React already escapes HTML, so this is NOT an XSS defence. It reduces SPOOFING: text that looks
 * identical to another string but is not (e.g. "USDC" with an invisible character inside it, or
 * text reordered by a right-to-left override). It removes control characters, bidirectional
 * controls and invisible/zero-width characters, collapses whitespace, and truncates on grapheme
 * boundaries so emoji are never split.
 *
 * It CANNOT detect homoglyphs: a Cyrillic "а" (U+0430) looks like a Latin "a" and is left as is.
 * The UI must therefore always show the contract address next to a token name and must never
 * treat a name or symbol as an identity.
 *
 * Characters are identified by numeric code point, not regex escapes, so the intent is explicit.
 */

const inRange = (code: number, from: number, to: number) => code >= from && code <= to;

/** Always removed: bidi controls, invisible formatting characters, tag characters, fillers. */
function isAlwaysStripped(code: number): boolean {
  return (
    code === 0x00ad || // soft hyphen
    code === 0x034f || // combining grapheme joiner
    code === 0x061c || // Arabic letter mark
    code === 0x115f ||
    code === 0x1160 || // Hangul choseong/jungseong fillers
    code === 0x17b4 ||
    code === 0x17b5 || // Khmer inherent vowels
    inRange(code, 0x180b, 0x180f) || // Mongolian variation selectors / vowel separator
    code === 0x200b || // zero-width space
    code === 0x200e ||
    code === 0x200f || // LRM, RLM
    inRange(code, 0x2028, 0x202e) || // line/paragraph separators, bidi embeddings and overrides
    inRange(code, 0x2060, 0x206f) || // word joiner, invisible operators, isolates, deprecated format
    code === 0x3164 || // Hangul filler
    code === 0xfeff || // zero-width no-break space / BOM
    code === 0xffa0 || // halfwidth Hangul filler
    inRange(code, 0xfff9, 0xfffb) || // interlinear annotation
    inRange(code, 0x1d173, 0x1d17a) || // musical formatting characters
    inRange(code, 0xe0000, 0xe007f) // tag characters
  );
}

/** Control characters other than tab, LF and CR (those are handled by whitespace collapsing). */
function isStrippedControl(code: number): boolean {
  if (code === 0x09 || code === 0x0a || code === 0x0d) return false;
  return code < 0x20 || inRange(code, 0x7f, 0x9f);
}

const isZeroWidthJoiner = (code: number) => code === 0x200c || code === 0x200d;
const isVariationSelector = (code: number) =>
  inRange(code, 0xfe00, 0xfe0f) || inRange(code, 0xe0100, 0xe01ef);

/** True if the text contains any control, bidi, invisible, joiner or variation-selector character. */
export function hasHiddenCharacters(input: string): boolean {
  for (const ch of input) {
    const code = ch.codePointAt(0)!;
    if (
      isAlwaysStripped(code) ||
      isStrippedControl(code) ||
      isZeroWidthJoiner(code) ||
      isVariationSelector(code)
    ) {
      return true;
    }
  }
  return false;
}

const isAscii = (code: number | undefined) => code !== undefined && code < 0x80;

export function sanitizeDisplayText(input: unknown, maxLength = 200): string {
  if (typeof input !== "string") return "";

  // Pass 1: drop characters that are never legitimate in a display name.
  const kept: number[] = [];
  for (const ch of input.normalize("NFC")) {
    const code = ch.codePointAt(0)!;
    if (!isAlwaysStripped(code) && !isStrippedControl(code)) kept.push(code);
  }

  // Pass 2: joiners and variation selectors are legitimate only inside non-Latin text and emoji.
  // Next to an ASCII character they are an invisible-character spoofing tool, so remove them.
  const out: number[] = [];
  for (let i = 0; i < kept.length; i++) {
    const code = kept[i];
    const prev = out[out.length - 1];
    const next = kept[i + 1];
    if (isZeroWidthJoiner(code)) {
      const betweenNonAscii =
        prev !== undefined && next !== undefined && !isAscii(prev) && !isAscii(next);
      if (!betweenNonAscii) continue;
    } else if (isVariationSelector(code)) {
      // Keep emoji presentation (U+FE0F) in keycap sequences such as "1️⃣".
      const keycap = code === 0xfe0f && next === 0x20e3;
      if ((prev === undefined || isAscii(prev)) && !keycap) continue;
    }
    out.push(code);
  }

  const cleaned = String.fromCodePoint(...out)
    .replace(/\s+/g, " ")
    .trim();

  // Truncate on grapheme boundaries so emoji and combined characters are never split.
  const graphemes = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(cleaned),
    (s) => s.segment,
  );
  if (graphemes.length <= maxLength) return cleaned;
  return `${graphemes.slice(0, Math.max(0, maxLength - 1)).join("")}…`;
}
