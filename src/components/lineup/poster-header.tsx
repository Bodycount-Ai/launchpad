import type { ReactNode } from "react";
import { TallyIcon } from "./poster";

/**
 * The red poster band that opens every Bodycount page, full width under the header: a small
 * kicker line, the page title in giant type, then the page's own intro. Server-safe.
 */
export function PosterHeader({
  kicker,
  title,
  children,
}: {
  kicker: string;
  title: string;
  children?: ReactNode;
}) {
  const size = Array.from(title).length > 10 ? "text-5xl sm:text-7xl" : "text-6xl sm:text-7xl";
  return (
    <header className="bg-accent relative -mx-4 -mt-6 overflow-hidden px-4 pt-8 pb-7 sm:-mt-8 sm:px-8">
      <TallyIcon className="text-ink-950/25 pointer-events-none absolute -top-6 -right-8 h-48 w-48" />
      <p className="font-display relative text-xs tracking-[0.2em] text-zinc-50/85 uppercase">
        {kicker}
      </p>
      <h1
        className={`font-display relative mt-2 leading-none tracking-wide text-zinc-50 uppercase ${size}`}
      >
        {title}
      </h1>
      {children ? (
        <div className="relative mt-3 max-w-2xl space-y-3 text-sm text-zinc-50/90">{children}</div>
      ) : null}
    </header>
  );
}
