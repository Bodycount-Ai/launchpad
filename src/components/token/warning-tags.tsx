/**
 * Clanker's automated warning tags. `null` = the source did not report the field (shown as
 * unavailable); an empty list = it reported none. Neither means "safe": the source says tags are
 * automated and incomplete.
 */
export function WarningTags({ warnings }: { warnings: string[] | null }) {
  if (warnings === null) return <span className="text-muted">Warnings unavailable</span>;
  if (warnings.length === 0) return <span className="text-muted">No warning tags returned</span>;
  return (
    <ul className="flex max-w-full min-w-0 flex-wrap gap-1" aria-label="Warning tags">
      {warnings.map((tag, i) => (
        <li
          key={`${tag}-${i}`}
          className="max-w-full rounded border border-amber-700/60 bg-amber-950/40 px-1.5 py-0.5 text-xs break-all text-amber-300 md:break-normal"
        >
          {tag}
        </li>
      ))}
    </ul>
  );
}
