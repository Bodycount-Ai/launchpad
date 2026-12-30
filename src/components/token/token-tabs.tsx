import Link from "next/link";
import { tokenHref } from "@/server/pages/token-query";

const LABELS: Record<string, string> = {
  overview: "Overview",
  holders: "Holders",
  trades: "Trades",
  chart: "Chart",
  traders: "Top traders",
};

/**
 * Tab links for the token page. Hidden until a second tab exists: one tab is not a choice.
 * `tabs` and `labels` are passed in so later stages only add entries.
 */
export function TokenTabs({
  address,
  current,
  tabs,
  labels = LABELS,
}: {
  address: string;
  current: string;
  tabs: readonly string[];
  labels?: Record<string, string>;
}) {
  if (tabs.length < 2) return null;
  return (
    <nav
      aria-label="Token sections"
      className="border-ink-800 flex [scrollbar-width:none] gap-1 overflow-x-auto border-b"
    >
      {tabs.map((tab) => (
        <Link
          key={tab}
          href={tokenHref(address, tab)}
          prefetch={false}
          aria-current={tab === current ? "page" : undefined}
          className={
            tab === current
              ? "border-accent -mb-px border-b-2 px-3 py-2.5 text-sm font-semibold whitespace-nowrap text-zinc-50"
              : "-mb-px border-b-2 border-transparent px-3 py-2.5 text-sm font-medium whitespace-nowrap text-zinc-400 hover:text-zinc-100"
          }
        >
          {labels[tab] ?? tab}
        </Link>
      ))}
    </nav>
  );
}
