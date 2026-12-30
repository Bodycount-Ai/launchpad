import { formatRate } from "@/lib/format";
import { WARNING_TAGS_DOCS_URL } from "@/lib/site";
import { TAX_BOUNDS_PERCENT, taxFacts, warningFacts } from "@/lib/risk-facts";
import type { Token } from "@/server/providers/types";
import { TaxBadge } from "./tax-badge";
import { TaxNote } from "./tax-note";
import { WarningsNote } from "./warnings-note";

const fact = "text-xs text-zinc-400";
/** Same as the explorer links: new tab, no opener, no referrer. */
const NEW_TAB = { target: "_blank", rel: "noopener noreferrer" } as const;

/**
 * Tax as the source reports it, with what the figure is and is not. A missing figure is stated as
 * missing, never as "no tax". Always carries the tax note.
 */
export function TaxFacts({ token }: { token: Pick<Token, "launchType" | "tax"> }) {
  const facts = taxFacts(token.launchType, token.tax);
  return (
    <div className="space-y-2">
      <p className="text-lg">
        <TaxBadge tax={token.tax} />
      </p>
      <ul className="space-y-1">
        {facts.kind === "reported" ? (
          <>
            <li className={fact}>
              Rates are set by the token&apos;s creator and read from the data source.
            </li>
            <li className={fact}>
              Clanker documents {TAX_BOUNDS_PERCENT.min}% to {TAX_BOUNDS_PERCENT.max}% for new v5
              launches.
              {facts.buyOutsideBounds || facts.sellOutsideBounds
                ? ` This token's ${
                    facts.buyOutsideBounds && facts.sellOutsideBounds
                      ? `buy (${formatRate(facts.buyPercent)}) and sell (${formatRate(facts.sellPercent)}) rates are`
                      : facts.buyOutsideBounds
                        ? `buy rate (${formatRate(facts.buyPercent)}) is`
                        : `sell rate (${formatRate(facts.sellPercent)}) is`
                  } outside that range; shown as the source reports it.`
                : ""}
            </li>
          </>
        ) : facts.kind === "missing_v5" ? (
          <li className={fact}>
            The source gave no usable tax figures for this v5 token. That is not the same as no tax.
          </li>
        ) : (
          <li className={fact}>
            The source reports tax for v5 (clanker_tax) tokens only. This token&apos;s launch type
            is <span className="font-mono">{facts.launchType || "not reported"}</span>, so no tax
            figure is shown. That does not mean it has no tax.
          </li>
        )}
      </ul>
      <TaxNote />
    </div>
  );
}

/**
 * The source's warning tags, each with Clanker's documented meaning. Tags we do not recognise are
 * shown as reported and labelled as having no description. No score, no verdict.
 */
export function WarningFacts({ warnings }: { warnings: string[] | null }) {
  const facts = warningFacts(warnings);
  return (
    <div className="space-y-2">
      {facts.kind === "unavailable" ? (
        <>
          <p className="text-muted">Warnings unavailable</p>
          <p className={fact}>
            The source did not report warning tags for this token. That is not the same as no
            warnings.
          </p>
        </>
      ) : facts.kind === "none" ? (
        <p className="text-muted">No warning tags returned</p>
      ) : (
        <ul className="space-y-2" aria-label="Warning tags">
          {facts.items.map((item) => (
            <li key={item.tag} className="space-y-1">
              <span className="inline-block max-w-full rounded border border-amber-700/60 bg-amber-950/40 px-1.5 py-0.5 text-xs break-all text-amber-300 md:break-normal">
                {item.tag}
              </span>
              <p className={fact}>
                {item.meaning ??
                  "No description: this tag is not in the Clanker documentation Bodycount was built against."}
              </p>
            </li>
          ))}
        </ul>
      )}
      <WarningsNote />
      <p className={fact}>
        Descriptions summarise{" "}
        <a href={WARNING_TAGS_DOCS_URL} {...NEW_TAB} className="underline">
          Clanker&apos;s warning tag documentation
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
        . Bodycount adds no score and does not rate tokens as safe or unsafe.
      </p>
    </div>
  );
}
