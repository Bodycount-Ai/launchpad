/** The small stamp that marks a Solana coin, in the poster's own type. */
export function SolStamp() {
  return (
    <span className="bg-ink-950 font-display shrink-0 rounded px-1.5 py-0.5 text-[11px] leading-none tracking-[0.15em] text-zinc-50 uppercase">
      Sol
      <span className="sr-only"> (Solana)</span>
    </span>
  );
}
