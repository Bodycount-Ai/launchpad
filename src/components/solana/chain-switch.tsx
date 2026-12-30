import Link from "next/link";

/**
 * Base or Solana, at the top of the Lineup and Drop one. Two plain links: each chain has its own
 * page, so nothing on the Base pages changes when Solana is switched off.
 */
export function ChainSwitch({
  current,
  baseHref,
  solanaHref,
}: {
  current: "base" | "solana";
  baseHref: string;
  solanaHref: string;
}) {
  const pill = (active: boolean) =>
    `font-display rounded-full px-4 py-1.5 text-lg tracking-wide uppercase ${
      active ? "bg-ink-950 text-zinc-50" : "text-ink-950 hover:bg-ink-950/15"
    }`;
  return (
    <nav
      aria-label="Chain"
      className="bg-accent inline-flex gap-1 rounded-full border-2 border-zinc-50 p-1 shadow-[4px_4px_0_0_#15100f]"
    >
      <Link
        href={baseHref}
        prefetch={false}
        aria-current={current === "base" ? "page" : undefined}
        className={pill(current === "base")}
      >
        Base
      </Link>
      <Link
        href={solanaHref}
        prefetch={false}
        aria-current={current === "solana" ? "page" : undefined}
        className={pill(current === "solana")}
      >
        Solana
      </Link>
    </nav>
  );
}
