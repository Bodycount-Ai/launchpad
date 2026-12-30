import Link from "next/link";
import type { ProviderErrorCode } from "@/server/providers/types";
import { retryHint } from "@/lib/format";
import { ErrorPanel } from "./error-panel";

const retryLink = "mt-2 inline-block underline";

/**
 * Failure panel for a provider error, chosen by error CODE only. It never receives or shows
 * upstream text, URLs, or validation detail. `retryHref` is a same-site link back to this view.
 */
export function LoadError({
  code,
  retryAfterSeconds,
  retryHref,
}: {
  code: ProviderErrorCode;
  retryAfterSeconds?: number;
  retryHref: string;
}) {
  const hint = retryHint(retryAfterSeconds);
  const retry = (
    <>
      <br />
      <Link href={retryHref} prefetch={false} className={retryLink}>
        Try again
      </Link>
    </>
  );
  switch (code) {
    case "rate_limited":
      return (
        <ErrorPanel title="The data source is busy">
          Requests are being limited right now. {hint}
          {retry}
        </ErrorPanel>
      );
    case "upstream_unavailable":
      return (
        <ErrorPanel title="Token data is temporarily unavailable">
          The data source did not answer. Nothing is shown rather than guessing. {hint}
          {retry}
        </ErrorPanel>
      );
    case "invalid_upstream":
      return (
        <ErrorPanel title="The data source returned data we could not read">
          Nothing is shown rather than guessing. Trying again may help, but this can also mean the
          source changed its format.{retry}
        </ErrorPanel>
      );
    default:
      return (
        <ErrorPanel title="Token data could not be loaded">Please try again.{retry}</ErrorPanel>
      );
  }
}

/** Our own per-visitor page limit (not the data source's). */
export function PageRateLimited({
  retryAfterSeconds,
  retryHref,
}: {
  retryAfterSeconds: number;
  retryHref: string;
}) {
  return (
    <ErrorPanel title="Too many requests">
      {retryHint(retryAfterSeconds)}
      <br />
      <Link href={retryHref} prefetch={false} className={retryLink}>
        Reload
      </Link>
    </ErrorPanel>
  );
}
