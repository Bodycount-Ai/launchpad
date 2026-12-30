import type { ReactNode } from "react";

/** Generic failure panel. Never receives or shows upstream text, URLs or stack traces. */
export function ErrorPanel({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div role="alert" className="rounded-lg border border-red-900/60 bg-red-950/30 p-4 text-sm">
      <p className="font-medium text-red-300">{title}</p>
      {children ? <div className="mt-1 text-zinc-400">{children}</div> : null}
    </div>
  );
}
