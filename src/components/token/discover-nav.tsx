import Link from "next/link";
import {
  DEFAULT_QUERY,
  SORTS,
  SORT_LABELS,
  SORT_TITLES,
  TYPES,
  TYPE_LABELS,
  discoverHref,
  sortHref,
  type DiscoverQuery,
} from "@/server/pages/discover";

const segBase = "shrink-0 rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors";
const segOn = `${segBase} bg-zinc-50 text-ink-950`;
const segOff = `${segBase} text-zinc-300 hover:bg-ink-800 hover:text-zinc-50`;
const pillBase = "shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors";
const pillOn = `${pillBase} border border-accent/60 bg-accent/10 text-pop`;
const pillOff = `${pillBase} border border-ink-700 text-zinc-300 hover:border-ink-600 hover:text-zinc-50`;

function SearchIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden="true"
      className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 fill-none stroke-zinc-400"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <circle cx="9" cy="9" r="6" />
      <path d="m13.5 13.5 3.5 3.5" />
    </svg>
  );
}

/**
 * Search, sort and filter controls as plain links and a plain GET form: no client JavaScript,
 * nothing prefetched. Clicking the active sort flips its direction (trending cannot flip: it is
 * always highest first). Every link goes back to the first page and keeps the other choices.
 */
export function DiscoverNav({ query }: { query: DiscoverQuery }) {
  return (
    <div className="space-y-4">
      <form method="get" action="/" className="flex gap-2">
        {query.sortBy !== DEFAULT_QUERY.sortBy ? (
          <input type="hidden" name="sortBy" value={query.sortBy} />
        ) : null}
        {query.sort !== DEFAULT_QUERY.sort ? (
          <input type="hidden" name="sort" value={query.sort} />
        ) : null}
        {query.type !== DEFAULT_QUERY.type ? (
          <input type="hidden" name="type" value={query.type} />
        ) : null}
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">Search name, symbol or address</span>
          <SearchIcon />
          <input
            type="search"
            name="q"
            defaultValue={query.q ?? ""}
            maxLength={100}
            minLength={2}
            placeholder="Search name, symbol, 0x address or @user"
            className="border-ink-700 bg-ink-900 focus:border-accent/70 focus:ring-accent/20 w-full rounded-xl border py-2.5 pr-3 pl-10 text-sm text-zinc-100 placeholder:text-zinc-400 focus:ring-4 focus:outline-none"
          />
        </label>
        <button
          type="submit"
          className="bg-ink-800 border-ink-600 hover:border-accent/60 shrink-0 rounded-xl border px-4 text-sm font-semibold text-zinc-100"
        >
          Search
        </button>
        {query.q ? (
          <Link
            href={discoverHref({ ...query, q: undefined, offset: 0 })}
            prefetch={false}
            className="flex shrink-0 items-center px-1 text-sm text-zinc-300 underline"
          >
            Clear
          </Link>
        ) : null}
      </form>
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <nav
          aria-label="Sort by"
          className="border-ink-800 bg-ink-900/80 -mx-4 flex gap-1 overflow-x-auto border-y p-1 sm:mx-0 sm:rounded-xl sm:border md:self-start"
        >
          {SORTS.map((sortBy) => {
            const active = sortBy === query.sortBy;
            const arrow = active && sortBy !== "trending" ? (query.sort === "asc" ? "↑" : "↓") : "";
            const dir = query.sort === "asc" ? "lowest first" : "highest first";
            return (
              <Link
                key={sortBy}
                href={sortHref(query, sortBy)}
                prefetch={false}
                title={SORT_TITLES[sortBy]}
                aria-current={active ? "page" : undefined}
                className={active ? segOn : segOff}
              >
                {SORT_LABELS[sortBy]}
                {arrow ? (
                  <>
                    <span aria-hidden="true"> {arrow}</span>
                    <span className="sr-only"> ({dir})</span>
                  </>
                ) : null}
              </Link>
            );
          })}
        </nav>
        <nav aria-label="Launch type" className="flex items-center gap-2 overflow-x-auto">
          {TYPES.map((type) => {
            const active = type === query.type;
            return (
              <Link
                key={type}
                href={discoverHref({ ...query, type, offset: 0 })}
                prefetch={false}
                aria-current={active ? "page" : undefined}
                className={active ? pillOn : pillOff}
              >
                {TYPE_LABELS[type]}
              </Link>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
