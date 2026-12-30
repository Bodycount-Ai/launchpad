import { UNAVAILABLE } from "@/lib/format";

/** The one way a missing value is shown. Never render 0, "-" or an empty cell instead. */
export function Unavailable({ title }: { title?: string }) {
  return (
    <span className="text-muted" title={title}>
      {UNAVAILABLE}
    </span>
  );
}
