import { formatRate } from "@/lib/format";
import { TAX_NOTE } from "@/lib/site";
import type { TokenTax } from "@/server/providers/types";

/**
 * Buy/sell tax as the creator set it. `null` means the source did not report tax (all pre-v5
 * launch types), which is NOT the same as "no tax". It is never the total cost of a trade: render
 * <TaxNote /> on every page that shows this, and never label it a total.
 */
export function TaxBadge({ tax }: { tax: TokenTax | null }) {
  if (!tax) {
    return (
      <span className="text-muted" title={TAX_NOTE}>
        Tax not reported
      </span>
    );
  }
  return (
    <span className="whitespace-nowrap text-zinc-200" title={TAX_NOTE}>
      Buy {formatRate(tax.buyPercent)} · Sell {formatRate(tax.sellPercent)}
    </span>
  );
}
