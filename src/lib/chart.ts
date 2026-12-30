import type { Candle, CandleResolution } from "@/server/providers/types";

/** Candle length in seconds. The provider aligns requests to it; the chart spaces candles by it. */
export const CANDLE_STEP_SECONDS: Record<CandleResolution, number> = {
  "1": 60,
  "5": 300,
  "15": 900,
  "60": 3600,
  "240": 14_400,
  "1D": 86_400,
};

export const TIMEFRAME_LABELS: Record<CandleResolution, string> = {
  "1": "1m",
  "5": "5m",
  "15": "15m",
  "60": "1h",
  "240": "4h",
  "1D": "1D",
};

export const DEFAULT_TIMEFRAME: CandleResolution = "60";

/** How many of the newest candles the chart asks for and draws. */
export const CHART_CANDLES = 100;

/** Drawing space (SVG user units; the SVG scales to its container). */
export const CHART = { width: 1000, priceHeight: 300, gap: 16, volumeHeight: 80, pad: 8 } as const;
export const CHART_HEIGHT = CHART.priceHeight + CHART.gap + CHART.volumeHeight;

const MAX_BODY = 30;
/** Beyond this many time slots, quiet periods are squeezed out instead of drawn to scale. */
const MAX_SLOTS = 400;

export type Direction = "up" | "down" | "flat";

export interface DrawnCandle {
  time: number;
  direction: Direction;
  /** Centre x. */
  x: number;
  bodyWidth: number;
  wickTop: number;
  wickBottom: number;
  bodyTop: number;
  bodyHeight: number;
  volumeTop: number;
  volumeHeight: number;
}

export interface ChartGeometry {
  candles: DrawnCandle[];
  /** Price range drawn (includes padding), and the real range of the data. */
  high: number;
  low: number;
  maxVolume: number;
  /** True when quiet periods between candles are not drawn to scale. */
  compressed: boolean;
  gridY: number[];
}

/**
 * Turns candles (ascending by time, as the provider returns them) into drawing coordinates. Pure
 * and total: no candle is altered or invented, bad input gives `null` rather than a wrong chart.
 * Periods without a candle are real gaps and stay empty (position follows the candle's time),
 * unless that would shrink the candles to hairlines (see MAX_SLOTS).
 */
export function buildChart(
  candles: readonly Candle[],
  resolution: CandleResolution,
): ChartGeometry | null {
  if (candles.length === 0) return null;
  const step = CANDLE_STEP_SECONDS[resolution];
  const valid = candles.every(
    (c) =>
      Number.isFinite(c.time) &&
      [c.open, c.high, c.low, c.close, c.volume].every((v) => Number.isFinite(v) && v >= 0),
  );
  if (!valid) return null;
  for (let i = 1; i < candles.length; i++) if (candles[i].time <= candles[i - 1].time) return null;

  let high = Math.max(...candles.map((c) => Math.max(c.high, c.open, c.close)));
  let low = Math.min(...candles.map((c) => Math.min(c.low, c.open, c.close)));
  if (high === low) {
    // A flat series: give it a visible band rather than dividing by zero.
    const band = high > 0 ? high * 0.05 : 1;
    high += band;
    low = Math.max(0, low - band);
  }
  const maxVolume = Math.max(...candles.map((c) => c.volume));

  const first = candles[0].time;
  const slotsReal = Math.round((candles[candles.length - 1].time - first) / step) + 1;
  const compressed = slotsReal > MAX_SLOTS;
  const slots = compressed ? candles.length : slotsReal;
  const slotWidth = CHART.width / slots;
  const bodyWidth = Math.min(MAX_BODY, Math.max(1.5, slotWidth * 0.7));

  const top = CHART.pad;
  const span = CHART.priceHeight - 2 * CHART.pad;
  const y = (p: number) => top + ((high - p) / (high - low)) * span;
  const volTop = CHART.priceHeight + CHART.gap;

  const drawn = candles.map((c, i): DrawnCandle => {
    const slot = compressed ? i : Math.round((c.time - first) / step);
    const yOpen = y(c.open);
    const yClose = y(c.close);
    const volumeHeight = maxVolume > 0 ? (c.volume / maxVolume) * CHART.volumeHeight : 0;
    return {
      time: c.time,
      direction: c.close > c.open ? "up" : c.close < c.open ? "down" : "flat",
      x: (slot + 0.5) * slotWidth,
      bodyWidth,
      wickTop: y(Math.max(c.high, c.open, c.close)),
      wickBottom: y(Math.min(c.low, c.open, c.close)),
      bodyTop: Math.min(yOpen, yClose),
      bodyHeight: Math.max(1, Math.abs(yOpen - yClose)),
      volumeTop: volTop + CHART.volumeHeight - volumeHeight,
      volumeHeight,
    };
  });
  const gridY = [0, 1, 2, 3].map((i) => top + (span * i) / 3);
  return { candles: drawn, high, low, maxVolume, compressed, gridY };
}
