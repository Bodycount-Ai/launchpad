"use client";

import { useEffect, useState } from "react";

/**
 * Copies a contract address to the clipboard. It only writes the text it was given: it fetches
 * nothing and reads no wallet. When the browser refuses, it says so, and the address stays on the
 * page to select by hand.
 */
export function CopyAddress({
  address,
  label = "Copy address",
}: {
  address: string;
  label?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const t = window.setTimeout(() => setState("idle"), 2000);
    return () => window.clearTimeout(t);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={copy}
        className="border-ink-700 bg-ink-850 hover:bg-ink-800 rounded-md border px-2 py-0.5 text-xs font-semibold text-zinc-200"
      >
        {state === "copied" ? "Copied" : label}
      </button>
      <span role="status" aria-live="polite" className="text-xs text-zinc-400">
        {state === "copied"
          ? "Address copied."
          : state === "failed"
            ? "Could not copy. Select the address to copy it."
            : ""}
      </span>
    </span>
  );
}
