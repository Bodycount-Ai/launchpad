import { Freshness } from "@/components/token/freshness";
import { LoadError } from "@/components/token/load-error";
import { TaxBadge } from "@/components/token/tax-badge";
import { TaxNote } from "@/components/token/tax-note";
import { WarningTags } from "@/components/token/warning-tags";
import { AccountBalances } from "@/components/wallet/account-balances";
import { currentTimeMs } from "@/server/pages/clock";
import { KNOWN_TOKEN_COUNT, loadKnownTokens } from "@/server/pages/account";
import type { PageAccess } from "@/server/security/page-guard";

/**
 * The data part of the account page: loads the bounded known-token list on the server and hands
 * it to the client island that reads balances. `page.tsx` calls guardPage() first.
 */
export async function AccountPanel({ access }: { access: PageAccess }) {
  const result = await loadKnownTokens(access);
  if (!result.ok) {
    return (
      <LoadError
        code={result.error.code}
        retryAfterSeconds={result.error.retryAfterSeconds}
        retryHref="/account"
      />
    );
  }
  return (
    <div className="space-y-4">
      {result.stale ? (
        <p className="text-sm text-amber-400">
          The list of tokens to check is the last one we received (
          <Freshness
            updatedAt={new Date(result.fetchedAt).toISOString()}
            stale
            staleCause={result.staleCause}
            nowMs={currentTimeMs()}
          />
          ).
        </p>
      ) : null}
      {result.data.tokens.length === 0 ? (
        <p className="border-ink-800 bg-ink-900/60 rounded-xl border p-4 text-sm text-zinc-400">
          The data source returned no tokens to check ({KNOWN_TOKEN_COUNT} expected), so only your
          ETH balance can be shown.
        </p>
      ) : null}
      <AccountBalances
        tokens={result.data.tokens.map(({ address, name, symbol }) => ({ address, name, symbol }))}
        details={Object.fromEntries(
          result.data.tokens.map((t) => [
            t.address,
            <div key={t.address} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <TaxBadge tax={t.tax} />
              <WarningTags warnings={t.warnings} />
            </div>,
          ]),
        )}
      />
      <TaxNote />
    </div>
  );
}
