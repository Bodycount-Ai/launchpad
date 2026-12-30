"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A token's logo in a fixed box. `imageUrl` is the source's logo after `tokenImageUrl`
 * (src/lib/token-image.ts) filtered it: untrusted third-party content, shown as decoration only. It
 * says nothing about the token. With no logo, or one that fails to load, the box shows a neutral
 * placeholder: the first letters of the symbol on a plain grey tile. The symbol is untrusted text
 * and is rendered as plain text. The box is the same size either way, so a logo never moves the
 * layout.
 */
function initials(symbol: string): string {
  const letters = Array.from(symbol.replace(/[^\p{L}\p{N}]/gu, ""));
  return (letters.slice(0, 2).join("") || "?").toUpperCase();
}

const BOX = {
  lg: { className: "h-14 w-14 rounded-2xl text-lg", px: 56 },
  md: { className: "h-10 w-10 rounded-xl text-sm", px: 40 },
  sm: { className: "h-6 w-6 rounded-full text-[10px]", px: 24 },
} as const;

export function TokenAvatar({
  symbol,
  imageUrl = null,
  size = "md",
}: {
  /** Kept for callers; the placeholder no longer takes a colour from it. */
  address?: string;
  symbol: string;
  imageUrl?: string | null;
  size?: "sm" | "md" | "lg";
}) {
  const box = BOX[size];
  // The URL that failed, so a different URL (a re-render with new data) gets its own try.
  const [failed, setFailed] = useState<string | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const showImage = imageUrl !== null && failed !== imageUrl;

  // An image that failed before React attached its error handler (server-rendered markup) fires no
  // error event later, so check once after mount.
  useEffect(() => {
    const el = img.current;
    if (imageUrl && el && el.complete && el.naturalWidth === 0) setFailed(imageUrl);
  }, [imageUrl]);

  return (
    <span
      aria-hidden="true"
      data-token-avatar={showImage ? "logo" : "placeholder"}
      className={`bg-ink-800 flex shrink-0 items-center justify-center overflow-hidden font-bold tracking-tight text-zinc-300 ${box.className}`}
    >
      {showImage ? (
        // A plain <img>: next/image sets an inline style, which the CSP blocks, and the app runs no
        // image optimiser (an extra server-side fetch surface).
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={img}
          src={imageUrl}
          alt=""
          width={box.px}
          height={box.px}
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setFailed(imageUrl)}
          className="h-full w-full object-cover"
        />
      ) : (
        initials(symbol)
      )}
    </span>
  );
}
