"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Bodycount's poster pieces (browser side; the plain helpers are in poster-style.ts), shared by the Lineup (home) and the coin page: the tally mark, the
 * coin's picture in its ring of tally ticks, the velvet rope, and the hand-cut button edges.
 */

function initials(symbol: string): string {
  const letters = Array.from(symbol.replace(/[^\p{L}\p{N}]/gu, ""));
  return (letters.slice(0, 2).join("") || "?").toUpperCase();
}

/** Four bars and a lipstick swipe: the tally mark, drawn inline so it takes Tailwind colours. */
export function TallyIcon({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 128 128" aria-hidden="true" className={className}>
      <g transform="translate(26 24)" className="fill-current">
        <rect x="0" y="0" width="12.8" height="80" rx="6.4" />
        <rect x="20.8" y="0" width="12.8" height="80" rx="6.4" />
        <rect x="41.6" y="0" width="12.8" height="80" rx="6.4" />
        <rect x="62.4" y="0" width="12.8" height="80" rx="6.4" />
        <path d="M-7.3,64 Q30.9,34.5 82.5,16 Q44.6,50.3 -4.4,73.1 Z" className="fill-accent" />
      </g>
    </svg>
  );
}

/** The coin's picture, huge, inside a ring of tally marks. Untrusted third-party image: decoration only. */
export function CoinPicture({ symbol, imageUrl }: { symbol: string; imageUrl: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const showImage = Boolean(imageUrl) && failed !== imageUrl;
  useEffect(() => {
    const el = img.current;
    if (imageUrl && el && el.complete && el.naturalWidth === 0) setFailed(imageUrl);
  }, [imageUrl]);

  // 40 tally ticks around the ring, every fifth one a lipstick swipe.
  const ticks = Array.from({ length: 40 }, (_, i) => i);
  return (
    <div className="relative mx-auto aspect-square w-[78%] max-w-[22rem]">
      <svg viewBox="0 0 200 200" aria-hidden="true" className="absolute inset-0 h-full w-full">
        <circle cx="100" cy="100" r="97" className="fill-ink-950" />
        {ticks.map((i) => (
          <rect
            key={i}
            x="98"
            y="6"
            width="4"
            height="13"
            rx="2"
            transform={`rotate(${i * 9} 100 100)`}
            className={i % 5 === 4 ? "fill-accent" : "fill-zinc-50"}
          />
        ))}
      </svg>
      <div className="border-ink-950 absolute inset-[13%] overflow-hidden rounded-full border-[6px] bg-zinc-50">
        {showImage ? (
          // A plain <img>: next/image sets an inline style, which the CSP blocks.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={img}
            src={imageUrl ?? undefined}
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            draggable={false}
            onError={() => setFailed(imageUrl)}
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="font-display text-ink-950 flex h-full w-full items-center justify-center text-7xl">
            {initials(symbol)}
          </span>
        )}
      </div>
    </div>
  );
}

/** Two posts and a sagging rope across the bottom of the coin: the queue outside the club. */
export function VelvetRope() {
  return (
    <svg
      viewBox="0 0 360 80"
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 bottom-2 mx-auto h-auto w-full max-w-[26rem]"
    >
      <path
        d="M30,22 Q180,92 330,22"
        className="stroke-ink-950 fill-none"
        strokeWidth="11"
        strokeLinecap="round"
      />
      <path d="M30,22 Q180,92 330,22" className="fill-none stroke-zinc-50/25" strokeWidth="3" />
      {[30, 330].map((x) => (
        <g key={x}>
          <rect x={x - 6} y="18" width="12" height="62" rx="3" className="fill-ink-950" />
          <circle cx={x} cy="16" r="11" className="stroke-ink-950 fill-zinc-50" strokeWidth="4" />
        </g>
      ))}
    </svg>
  );
}
