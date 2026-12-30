/** Shown once wherever warning tags are shown. "No tags" is never a statement of safety. */
export function WarningsNote() {
  return (
    <p className="text-muted text-xs">
      Warning tags are automated checks by clanker.world and are incomplete. A token without tags is
      not guaranteed to be safe.
    </p>
  );
}
