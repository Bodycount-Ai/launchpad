import { CHART, CHART_HEIGHT, buildChart } from "@/lib/chart";
import { formatPrice } from "@/lib/format";
import type { Candle, CandleResolution } from "@/server/providers/types";

const BODY = {
  up: "fill-ink-950 stroke-emerald-400",
  down: "fill-rose-400 stroke-rose-400",
  flat: "fill-zinc-400 stroke-zinc-400",
} as const;
const WICK = {
  up: "stroke-emerald-400",
  down: "stroke-rose-400",
  flat: "stroke-zinc-400",
} as const;
const VOLUME = {
  up: "fill-emerald-400/40",
  down: "fill-rose-400/40",
  flat: "fill-zinc-400/40",
} as const;

/**
 * Candlesticks with volume bars underneath, as one inline SVG (no script, no dependency, no
 * inline styles: classes and SVG attributes only). Up and down candles differ by fill as well as
 * colour (up = hollow, down = solid). Only the real candles are drawn; periods without a candle
 * stay empty. Returns nothing when the candles cannot be drawn safely.
 */
export function CandleChart({
  candles,
  resolution,
}: {
  candles: readonly Candle[];
  resolution: CandleResolution;
}) {
  const g = buildChart(candles, resolution);
  if (!g) return null;
  const last = candles[candles.length - 1];
  return (
    <svg
      viewBox={`0 0 ${CHART.width} ${CHART_HEIGHT}`}
      role="img"
      aria-label={`Candlestick chart of ${candles.length} candles with volume. Latest close ${formatPrice(last.close)}.`}
      className="border-ink-800 bg-ink-950 h-auto w-full rounded-lg border"
    >
      {g.gridY.map((y) => (
        <line
          key={y}
          x1="0"
          x2={CHART.width}
          y1={y}
          y2={y}
          className="stroke-ink-800"
          strokeWidth="1"
        />
      ))}
      {g.candles.map((c) => (
        <g key={c.time} data-candle={c.direction}>
          <line
            x1={c.x}
            x2={c.x}
            y1={c.wickTop}
            y2={c.wickBottom}
            className={WICK[c.direction]}
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
          <rect
            x={c.x - c.bodyWidth / 2}
            y={c.bodyTop}
            width={c.bodyWidth}
            height={c.bodyHeight}
            className={BODY[c.direction]}
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
          {c.volumeHeight > 0 ? (
            <rect
              x={c.x - c.bodyWidth / 2}
              y={c.volumeTop}
              width={c.bodyWidth}
              height={c.volumeHeight}
              className={VOLUME[c.direction]}
            />
          ) : null}
        </g>
      ))}
    </svg>
  );
}
