"use client";

import { useState } from "react";
import {
  CONCENTRATION_THRESHOLDS,
  DEFAULT_CONCENTRATION_THRESHOLD,
  parseThreshold,
} from "@/lib/concentration";
import { formatShare } from "@/lib/format";

/**
 * Warns when the 10 largest unlabelled wallets hold more than the threshold the person picked
 * (for this page view; nothing is stored). `share` is Bodycount's own sum of the listed rows; null means it
 * could not be calculated, and then no verdict is given either way.
 */
export function ConcentrationWarning({ share }: { share: number | null }) {
  const [threshold, setThreshold] = useState(DEFAULT_CONCENTRATION_THRESHOLD);
  const over = share !== null && share > threshold;
  return (
    <div
      className={`rounded-xl border p-3 text-sm ${
        over
          ? "border-pop/60 bg-pop/10 text-zinc-100"
          : "border-ink-800 bg-ink-900/60 text-zinc-300"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role={over ? "alert" : undefined}>
          {share === null ? (
            <>Top-10 concentration can&apos;t be calculated from the listed wallets.</>
          ) : over ? (
            <>
              <strong className="text-pop font-bold">High concentration:</strong> the 10 largest
              unlabelled wallets hold {formatShare(share, 1)} of supply, above your {threshold}%
              limit.
            </>
          ) : (
            <>
              The 10 largest unlabelled wallets hold {formatShare(share, 1)} of supply, within your{" "}
              {threshold}% limit.
            </>
          )}
        </p>
        <label className="flex items-center gap-2 text-xs text-zinc-400">
          Warn above
          <select
            value={threshold}
            onChange={(e) => setThreshold(parseThreshold(e.target.value))}
            className="border-ink-700 bg-ink-950 rounded-lg border px-2 py-1 text-zinc-100"
          >
            {CONCENTRATION_THRESHOLDS.map((t) => (
              <option key={t} value={t}>
                {t}%
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="mt-1 text-xs text-zinc-400">
        Calculated by Bodycount from the source&apos;s holder list. Wallets the source labels (pool,
        vault, burn, creator) are left out.
      </p>
    </div>
  );
}
