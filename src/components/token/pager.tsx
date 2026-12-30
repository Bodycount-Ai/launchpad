import Link from "next/link";
import { formatCount } from "@/lib/format";
import { MAX_OFFSET, PAGE_SIZE, pageHref, type DiscoverQuery } from "@/server/pages/discover";

const btn =
  "inline-block rounded-lg border border-ink-600 bg-ink-850 px-4 py-2 text-sm font-semibold text-zinc-100 hover:border-accent/60";

/**
 * Previous and Next as plain links. The position line says "about" because the source's total is an
 * estimate. Paging stops at MAX_OFFSET (the source rejects far offsets) and says so.
 */
export function Pager({
  query,
  shown,
  total,
  hasNext,
  capped,
}: {
  query: DiscoverQuery;
  /** Rows on this page. */
  shown: number;
  total: number | null;
  hasNext: boolean;
  /** More rows exist but paging stops at MAX_OFFSET. */
  capped: boolean;
}) {
  const first = query.offset + 1;
  const last = query.offset + shown;
  const hasPrev = query.offset > 0;
  if (!hasPrev && !hasNext && !capped) return null;
  return (
    <nav aria-label="Pagination" className="flex flex-wrap items-center justify-center gap-3">
      {hasPrev ? (
        <Link
          href={pageHref(query, Math.max(0, query.offset - PAGE_SIZE))}
          prefetch={false}
          rel="prev"
          className={btn}
        >
          Previous
        </Link>
      ) : null}
      {shown > 0 ? (
        <p className="text-sm text-zinc-400">
          {formatCount(first)}&ndash;{formatCount(last)}
          {total !== null && total >= last ? <> of about {formatCount(total)}</> : null}
        </p>
      ) : null}
      {hasNext ? (
        <Link
          href={pageHref(query, query.offset + PAGE_SIZE)}
          prefetch={false}
          rel="next"
          className={btn}
        >
          Next
        </Link>
      ) : null}
      {capped ? (
        <p className="text-muted text-xs">
          Only the first {formatCount(MAX_OFFSET + PAGE_SIZE)} results can be browsed. Narrow the
          search or change the sort to see others.
        </p>
      ) : null}
    </nav>
  );
}
