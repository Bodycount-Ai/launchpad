import { TAX_NOTE } from "@/lib/site";

/** The required explanation of what the tax figure does and does not include. */
export function TaxNote() {
  return <p className="text-muted text-xs">{TAX_NOTE}</p>;
}
