import Link from "next/link";

/** No rows came back for a valid query. `q` is already validated and at most 100 characters. */
export function EmptyResults({
  q,
  resetHref,
  clearTypeHref,
  firstPageHref,
}: {
  q?: string;
  resetHref: string;
  /** Set when a launch-type filter is active, to offer removing it. */
  clearTypeHref?: string;
  /** Set when this is a later page, so an empty result can send the visitor back. */
  firstPageHref?: string;
}) {
  return (
    <div className="border-ink-800 bg-ink-900/60 space-y-2 rounded-xl border p-4 text-sm text-zinc-400">
      <p className="text-zinc-300">
        {firstPageHref ? (
          "There are no more tokens on this page."
        ) : q ? (
          <>No tokens match &ldquo;{q}&rdquo;.</>
        ) : (
          "No tokens to show for this view."
        )}
      </p>
      <p>
        {firstPageHref ? (
          <>
            <Link href={firstPageHref} prefetch={false} className="underline">
              Back to the first page
            </Link>
            {" · "}
          </>
        ) : null}
        {clearTypeHref ? (
          <>
            <Link href={clearTypeHref} prefetch={false} className="underline">
              Show all launch types
            </Link>
            {" · "}
          </>
        ) : null}
        <Link href={resetHref} prefetch={false} className="underline">
          Reset search
        </Link>
      </p>
    </div>
  );
}
