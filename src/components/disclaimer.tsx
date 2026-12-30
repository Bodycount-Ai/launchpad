import { DISCLAIMER } from "@/lib/site";

export function Disclaimer() {
  return (
    <div className="text-muted space-y-1 text-xs">
      <p>{DISCLAIMER.risk}</p>
    </div>
  );
}
