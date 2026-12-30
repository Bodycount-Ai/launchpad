/* eslint-disable react/forbid-dom-props -- Satori draws these on the server into a PNG; it reads
   inline styles only, and no browser (or CSP) ever sees this markup. See docs/SECURITY.md. */
import "server-only";

import type { CSSProperties, ReactNode } from "react";
import { SITE } from "@/lib/site";
import {
  SHARE_CARD_SIZE,
  bodiesText,
  cardInitial,
  cardText,
  cardTicker,
  clickerDigits,
  coinCaption,
  tickerFontSize,
} from "@/lib/share-card";

/** Bodycount AI look (the same colours as the site). */
const NIGHT = "#15100F";
const RED = "#CC1B34";
const POP = "#F24459";
const CREAM = "#F4EBDD";
const SMOKE = "#A39486";
const SURF = "#1F1816";
const MUTED = "#6E6258";
const WALL = "#241C1A";

const { width: W, height: H } = SHARE_CARD_SIZE;

type Anchor = "start" | "middle" | "end";

/**
 * Text placed like SVG text: `x`/`y` is the baseline point, so the drawings' coordinates carry
 * over. Satori lays out boxes from the top, so the box starts one ascent above the baseline.
 */
function T({
  x,
  y,
  size,
  children,
  color = CREAM,
  font = "Inter",
  weight = 400,
  spacing = 0,
  anchor = "start",
  opacity = 1,
  box = 1000,
}: {
  x: number;
  y: number;
  size: number;
  children: ReactNode;
  color?: string;
  font?: "Anton" | "Inter";
  weight?: 400 | 500 | 700 | 800;
  spacing?: number;
  anchor?: Anchor;
  opacity?: number;
  box?: number;
}) {
  const ascent = font === "Anton" ? 1.02 : 0.94;
  const left = anchor === "start" ? x : anchor === "middle" ? x - box / 2 : x - box;
  const style: CSSProperties = {
    position: "absolute",
    left,
    top: y - size * ascent,
    width: box,
    display: "flex",
    justifyContent: anchor === "start" ? "flex-start" : anchor === "middle" ? "center" : "flex-end",
    fontFamily: font,
    fontWeight: weight,
    fontSize: size,
    lineHeight: 1.2,
    letterSpacing: spacing,
    color,
    opacity,
    whiteSpace: "nowrap",
  };
  return <div style={style}>{children}</div>;
}

/** A full-card SVG layer for the shapes (Satori draws inline SVG as a picture). */
function Shapes({ children }: { children: ReactNode }) {
  return (
    <svg
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      style={{ position: "absolute", left: 0, top: 0 }}
    >
      {children}
    </svg>
  );
}

/** Four tally bars and the curved lipstick swipe: the Bodycount mark. */
function tallyMark(x: number, y: number, h: number, bar: string, swipe: string) {
  const g = h * 0.26;
  const w = h * 0.16;
  const x0 = x - 0.35 * g;
  const y0 = y + h * 0.8;
  const x1 = x + 3 * g + w + 0.35 * g;
  const y1 = y + h * 0.2;
  const t = w * 1.25;
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2 + h * 0.1;
  return (
    <g>
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={x + i * g} y={y} width={w} height={h} rx={w / 2} fill={bar} />
      ))}
      <path
        d={`M${x0},${y0} Q${mx - t * 0.3},${my - t * 0.55} ${x1},${y1} Q${mx + t * 0.3},${my + t * 0.75} ${x0 + t * 0.2},${y0 + t * 0.55} Z`}
        fill={swipe}
      />
    </g>
  );
}

/** A plain five-bar tally group (four bars and a straight slash), for backgrounds. */
function tallyGroup(key: string, x: number, y: number, h: number, color: string) {
  const gp = h * 0.24;
  const w = h * 0.11;
  return (
    <g key={key}>
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x={x + i * gp} y={y} width={w} height={h} rx={w / 2} fill={color} />
      ))}
      <path
        d={`M${x - gp * 0.4},${y + h * 0.78} L${x + 3 * gp + w + gp * 0.4},${y + h * 0.22}`}
        stroke={color}
        strokeWidth={w * 0.9}
        strokeLinecap="round"
      />
    </g>
  );
}

/** The hand-cut edge used on the site's buttons. */
const CUT = [
  [0, 0.04],
  [0.12, 0],
  [0.27, 0.05],
  [0.44, 0.01],
  [0.6, 0.05],
  [0.77, 0],
  [0.92, 0.04],
  [1, 0],
  [0.99, 0.35],
  [1, 0.7],
  [0.98, 1],
  [0.81, 0.96],
  [0.63, 1],
  [0.46, 0.95],
  [0.29, 1],
  [0.13, 0.96],
  [0, 1],
  [0.02, 0.66],
  [0, 0.31],
] as const;
function cutPath(x: number, y: number, w: number, h: number) {
  return `M${CUT.map(([px, py]) => `${(x + px * w).toFixed(1)},${(y + py * h).toFixed(1)}`).join(" L")} Z`;
}

function Card({ background, children }: { background: string; children: ReactNode }) {
  return (
    <div
      style={{
        width: W,
        height: H,
        display: "flex",
        position: "relative",
        background,
        fontFamily: "Inter",
      }}
    >
      {children}
    </div>
  );
}

/** Brand mark and address along the bottom of every card. */
function Footer({ swipe }: { swipe: string }) {
  return (
    <>
      <Shapes>{tallyMark(48, 564, 30, CREAM, swipe)}</Shapes>
      <T x={90} y={591} size={27} font="Anton" spacing={1.5}>
        {SITE.name.toUpperCase()}
      </T>
      <T x={1152} y={592} size={22} weight={700} anchor="end">
        {SITE.domain}
      </T>
    </>
  );
}

export interface CoinCardData {
  symbol: string;
  name: string;
  /** Body count (holder count). null = not reported yet. */
  holders: number | null;
  /** Market cap already formatted ("$323.85K"), or null when unknown. */
  marketCap: string | null;
  /** Which chain the coin is on, as printed on the card. Default "Base". */
  chainLabel?: "Base" | "Solana";
}

/** Coin card: the bouncer's door clicker showing the coin's body count. */
export function CoinCard({ symbol, name, holders, marketCap, chainLabel = "Base" }: CoinCardData) {
  const digits = clickerDigits(holders);
  const n = digits.length;
  const pitch = 335 / n;
  const digitWidth = pitch - 9;
  const digitSize = Math.round(86 * Math.min(1, 5 / n));
  const lead = holders == null ? 0 : n - String(Math.floor(Math.max(0, holders))).length;
  const ticker = cardTicker(symbol, name);
  const tickerSize = tickerFontSize(ticker, 552, 78, 44);
  const caption = coinCaption(holders);
  const shownName = cardText(name, 24) || ticker.slice(1);
  const info = marketCap
    ? `${shownName} · ${marketCap} market cap · ${chainLabel}`
    : `${shownName} · on ${chainLabel}`;

  return (
    <Card background={RED}>
      <Shapes>
        <g opacity={0.13}>
          {[0, 1, 2, 3].flatMap((i) =>
            [0, 1, 2].map((j) => tallyGroup(`${i}-${j}`, 700 + i * 120, 40 + j * 150, 90, NIGHT)),
          )}
        </g>
        <path
          d="M150,170 Q60,40 210,30 Q330,25 290,140"
          fill="none"
          stroke={NIGHT}
          strokeWidth={16}
          strokeLinecap="round"
        />
        <rect x={90} y={140} width={440} height={330} rx={70} fill={NIGHT} />
        <rect x={104} y={154} width={412} height={302} rx={58} fill="#E9E1D3" />
        <rect x={104} y={154} width={412} height={120} rx={58} fill="#F7F1E7" opacity={0.7} />
        <rect x={395} y={96} width={70} height={56} rx={14} fill={NIGHT} />
        <rect x={403} y={88} width={54} height={20} rx={8} fill={POP} />
        <rect x={135} y={235} width={350} height={128} rx={16} fill={NIGHT} />
        {digits.map((_, i) => (
          <g key={i}>
            <rect x={148 + i * pitch} y={247} width={digitWidth} height={104} rx={8} fill={SURF} />
            <rect x={148 + i * pitch} y={297} width={digitWidth} height={3} fill={NIGHT} />
          </g>
        ))}
        <circle cx={150} cy={420} r={10} fill={NIGHT} opacity={0.25} />
        <circle cx={470} cy={420} r={10} fill={NIGHT} opacity={0.25} />
        <path d={cutPath(600, 428, 250, 58)} fill={NIGHT} />
      </Shapes>
      {digits.map((d, i) => (
        <T
          key={i}
          x={148 + i * pitch + digitWidth / 2}
          y={333 - (86 - digitSize) * 0.45}
          size={digitSize}
          font="Anton"
          anchor="middle"
          box={digitWidth}
          color={holders != null && i < lead ? SMOKE : POP}
        >
          {d}
        </T>
      ))}
      <T x={310} y={214} size={20} weight={800} spacing={6} color={NIGHT} anchor="middle" box={400}>
        BODY COUNT
      </T>
      <T x={310} y={418} size={16} weight={700} spacing={4} color={MUTED} anchor="middle" box={400}>
        CLICK · CLICK · CLICK
      </T>

      <T x={600} y={150} size={20} font="Anton" spacing={5}>
        {caption.kicker}
      </T>
      <T x={596} y={236 - (78 - tickerSize) * 0.5} size={tickerSize} font="Anton" spacing={1}>
        {ticker}
      </T>
      <T x={600} y={300} size={30} weight={700}>
        {caption.lines[0]}
      </T>
      <T x={600} y={340} size={30} weight={700}>
        {caption.lines[1]}
      </T>
      <T x={600} y={394} size={21} weight={500}>
        {info}
      </T>
      <T x={725} y={467} size={26} font="Anton" spacing={1.5} anchor="middle" box={250}>
        SMASH OR NOPE →
      </T>
      <Footer swipe={NIGHT} />
    </Card>
  );
}

export interface LineupEntry {
  symbol: string;
  name: string;
  holders: number;
}

const COUNT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** Where each suspect stands, by how many there are, and how tall each rank is drawn. */
const SPOTS: Record<number, number[]> = { 1: [600], 2: [415, 785], 3: [230, 600, 970] };
const HEIGHTS = [380, 330, 285];

function Suspect({ entry, rank, x }: { entry: LineupEntry; rank: number; x: number }) {
  const top = 560 - HEIGHTS[rank - 1];
  const py = top + 170;
  const first = rank === 1;
  const count = COUNT.format(Math.floor(entry.holders));
  const countSize = Math.min(58, Math.floor(200 / (count.length * 0.5)));
  return (
    <>
      <Shapes>
        <path
          d={`M${x - 120},560 Q${x - 120},${top + 150} ${x},${top + 140} Q${x + 120},${top + 150} ${x + 120},560 Z`}
          fill={NIGHT}
        />
        <circle cx={x} cy={top + 70} r={68} fill={NIGHT} />
        <circle cx={x} cy={top + 70} r={56} fill={first ? RED : SURF} />
        <rect x={x - 110} y={py} width={220} height={118} rx={6} fill={CREAM} />
        <rect x={x - 110} y={py} width={220} height={30} rx={6} fill={first ? RED : NIGHT} />
        <rect x={x - 110} y={py + 24} width={220} height={6} fill={first ? RED : NIGHT} />
      </Shapes>
      <T x={x} y={top + 92} size={64} font="Anton" anchor="middle" box={112}>
        {cardInitial(entry.symbol, entry.name)}
      </T>
      <T x={x} y={py + 22} size={17} weight={800} spacing={2} anchor="middle" box={216}>
        {`No. ${rank} · ${cardTicker(entry.symbol, entry.name, 9)}`}
      </T>
      <T
        x={x}
        y={py + 86 - (58 - countSize) * 0.4}
        size={countSize}
        font="Anton"
        color={NIGHT}
        anchor="middle"
        box={216}
      >
        {count}
      </T>
      <T
        x={x}
        y={py + 108}
        size={15}
        weight={800}
        spacing={5}
        color={NIGHT}
        anchor="middle"
        box={216}
      >
        {Math.floor(entry.holders) === 1 ? "BODY" : "BODIES"}
      </T>
    </>
  );
}

/** Most Wanted card: the week's top three in a police lineup, the tallest at No. 1. */
export function MostWantedCard({ entries }: { entries: LineupEntry[] }) {
  const top = entries.slice(0, 3);
  const spots = SPOTS[top.length] ?? [];
  return (
    <Card background={WALL}>
      <Shapes>
        {[7, 6, 5, 4, 3].map((_, i) => {
          const y = 120 + i * 90;
          return (
            <g key={i}>
              <rect x={0} y={y} width={W} height={3} fill={CREAM} opacity={0.35} />
              {[1, 2, 3].map((k) => (
                <rect
                  key={k}
                  x={0}
                  y={y + k * 22}
                  width={W}
                  height={1}
                  fill={CREAM}
                  opacity={0.12}
                />
              ))}
            </g>
          );
        })}
        <rect x={0} y={560} width={W} height={70} fill={NIGHT} />
      </Shapes>
      {[7, 6, 5, 4, 3].map((ft, i) => (
        <T
          key={ft}
          x={1150}
          y={110 + i * 90}
          size={20}
          font="Anton"
          spacing={2}
          anchor="end"
          opacity={0.6}
        >
          {`${ft}'0"`}
        </T>
      ))}
      <T x={48} y={40} size={18} font="Anton" spacing={4} opacity={0.85}>
        THIS WEEK · RANKED BY BODY COUNT
      </T>
      <T x={48} y={106} size={64} font="Anton" spacing={3} color={POP}>
        MOST WANTED
      </T>
      {top.length === 0 ? (
        <>
          <T x={48} y={300} size={30} weight={700}>
            Quiet week. No new coin has a body count yet.
          </T>
          <T x={48} y={344} size={30} weight={700} color={SMOKE}>
            Be everyone&apos;s first: drop one.
          </T>
        </>
      ) : (
        top.map((entry, i) => <Suspect key={i} entry={entry} rank={i + 1} x={spots[i]} />)
      )}
      <Footer swipe={RED} />
    </Card>
  );
}

/** Shown when a card's numbers can't be read right now: the brand and what the site does. */
export function BrandCard() {
  return (
    <Card background={RED}>
      <Shapes>
        <g opacity={0.13}>
          {[0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) =>
            [0, 1, 2, 3].map((j) =>
              tallyGroup(`${i}-${j}`, 40 + i * 150, 30 + j * 160, 100, NIGHT),
            ),
          )}
        </g>
        {tallyMark(48, 150, 120, CREAM, NIGHT)}
      </Shapes>
      <T x={48} y={390} size={120} font="Anton" spacing={2}>
        {SITE.name.toUpperCase()}
      </T>
      <T x={48} y={450} size={30} weight={700}>
        Every coin wears its body count. Nope it or smash it.
      </T>
      <Footer swipe={NIGHT} />
    </Card>
  );
}

/** For text in tests and alt text: what a coin card says. */
export function coinCardSummary({ symbol, name, holders }: CoinCardData): string {
  const ticker = cardTicker(symbol, name);
  return holders == null ? `${ticker}: no body count yet` : `${ticker}: ${bodiesText(holders)}`;
}
