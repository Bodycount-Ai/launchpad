// @vitest-environment node
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { BrandCard, CoinCard, MostWantedCard } from "./cards";
import { CARD_CACHE_CONTROL, renderCard } from "./render";

/** Set SHARE_CARD_OUT to a folder to keep the drawn cards for a look. */
const OUT = process.env.SHARE_CARD_OUT;

async function draw(name: string, card: ReactElement) {
  const response = await renderCard(card);
  const png = Buffer.from(await response.arrayBuffer());
  if (OUT) await writeFile(join(OUT, `${name}.png`), png);
  return { response, png };
}

function pngSize(png: Buffer) {
  expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

const lineup = [
  { symbol: "staffa", name: "staffa", holders: 198 },
  { symbol: "JAIL", name: "JAILCAT", holders: 142 },
  { symbol: "PIGBUYS", name: "PigBuys", holders: 4 },
];

const cases: [string, ReactElement][] = [
  [
    "coin",
    <CoinCard
      key="coin"
      symbol="KellyClaude"
      name="KellyClaude"
      holders={7973}
      marketCap="$323.85K"
    />,
  ],
  [
    "coin-long-big",
    <CoinCard
      key="long"
      symbol="SUPERLONGTICKERNAME123"
      name="A coin with a really long name that keeps going"
      holders={1_234_567}
      marketCap="$12.3M"
    />,
  ],
  ["coin-new", <CoinCard key="new" symbol="🔥" name="Fresh one" holders={null} marketCap={null} />],
  ["coin-one", <CoinCard key="one" symbol="SOLO" name="Solo" holders={1} marketCap="$900" />],
  ["most-wanted", <MostWantedCard key="mw" entries={lineup} />],
  [
    "most-wanted-big",
    <MostWantedCard
      key="mwb"
      entries={[
        { symbol: "BIGGESTTICKER", name: "x", holders: 1_234_567 },
        { symbol: "B", name: "b", holders: 98_765 },
        { symbol: "🚀", name: "🚀", holders: 1 },
      ]}
    />,
  ],
  ["most-wanted-two", <MostWantedCard key="mw2" entries={lineup.slice(0, 2)} />],
  ["most-wanted-one", <MostWantedCard key="mw1" entries={lineup.slice(0, 1)} />],
  ["most-wanted-empty", <MostWantedCard key="mw0" entries={[]} />],
  ["brand", <BrandCard key="brand" />],
];

describe("share cards", () => {
  it.each(cases)(
    "draws %s as a 1200 x 630 PNG",
    async (name, card) => {
      const { response, png } = await draw(name, card);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe(CARD_CACHE_CONTROL);
      expect(pngSize(png)).toEqual({ width: 1200, height: 630 });
    },
    30_000,
  );
});
