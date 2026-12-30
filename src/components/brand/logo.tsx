import { SITE } from "@/lib/site";
import { TALLY_SVG } from "./tally.svg";

const TALLY_DATA_URL = `data:image/svg+xml;utf8,${encodeURIComponent(TALLY_SVG)}`;

/**
 * Bodycount's tally mark (tally.svg.ts). A plain <img> with a data URL: next/image sets an inline
 * style, which the CSP blocks, and `img-src` allows `data:`. Decorative: every use sits next to the
 * "Bodycount" name.
 */
export function LogoMark({ className = "h-9 w-9" }: { className?: string; size?: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={TALLY_DATA_URL}
      alt=""
      width={128}
      height={128}
      decoding="async"
      className={`shrink-0 ${className}`}
    />
  );
}

/** Mark plus wordmark. */
export function Logo() {
  return (
    <span className="flex items-center gap-1.5">
      <LogoMark />
      <span className="font-display text-xl tracking-wide text-zinc-50 uppercase">{SITE.name}</span>
    </span>
  );
}
