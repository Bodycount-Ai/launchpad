import "server-only";

import type { ImageResponse } from "next/og";

import { OG_FONT_BASE64 } from "./font-data";

type CardFonts = NonNullable<NonNullable<ConstructorParameters<typeof ImageResponse>[1]>["fonts"]>;

/**
 * The share cards' fonts (Anton and Inter, SIL Open Font License, the same faces the site uses).
 * The files in assets/og-fonts are built into the code as base64 (src/server/og/font-data.ts), so
 * drawing a card never reads a file or fetches a font, which also works on Cloudflare Workers.
 */
const FILES = [
  { name: "Anton", file: "anton-400.woff", weight: 400 },
  { name: "Inter", file: "inter-500.woff", weight: 500 },
  { name: "Inter", file: "inter-700.woff", weight: 700 },
  { name: "Inter", file: "inter-800.woff", weight: 800 },
] as const;

function decode(file: string): ArrayBuffer {
  const b64 = OG_FONT_BASE64[file];
  if (!b64) throw new Error(`share-card font missing: ${file}`);
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return bytes.buffer;
}

let decoded: CardFonts | null = null;

export function loadCardFonts(): Promise<CardFonts> {
  decoded ??= FILES.map(({ name, file, weight }) => ({
    name,
    data: decode(file),
    weight,
    style: "normal" as const,
  }));
  return Promise.resolve(decoded);
}
