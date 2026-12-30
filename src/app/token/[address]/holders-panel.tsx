import { ErrorPanel } from "@/components/token/error-panel";
import { HoldersView } from "@/components/token/holders-view";
import { LoadError } from "@/components/token/load-error";
import { currentTimeMs } from "@/server/pages/clock";
import { loadHolders } from "@/server/pages/holders";
import { tokenHref } from "@/server/pages/token-query";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The data part of the holders tab. `page.tsx` calls guardPage() first, confirms the token exists
 * (loadTokenDetail) and only then renders this, passing the proof.
 */
export async function HoldersPanel({ access, address }: { access: PageAccess; address: string }) {
  const result = await loadHolders(access, address);
  const retryHref = tokenHref(address, "holders");
  if (!result.ok) {
    if (result.error.code === "not_found") {
      return (
        <ErrorPanel title="No holder data">
          The data source has no holder information for this token.
        </ErrorPanel>
      );
    }
    return (
      <LoadError
        code={result.error.code}
        retryAfterSeconds={result.error.retryAfterSeconds}
        retryHref={retryHref}
      />
    );
  }
  return (
    <HoldersView
      snapshot={result.data}
      fetchedAt={result.fetchedAt}
      stale={result.stale}
      staleCause={result.staleCause}
      nowMs={currentTimeMs()}
    />
  );
}
