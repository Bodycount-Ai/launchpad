"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useWallet } from "@/components/wallet/wallet-context";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Look up the tokens of any creator wallet, or of the connected one. Only changes the page URL. */
export function CreatorLookup({ current }: { current: string | null }) {
  const router = useRouter();
  const { snapshot } = useWallet();
  const account =
    snapshot.phase === "connected" && snapshot.account ? snapshot.account.toLowerCase() : null;
  const [value, setValue] = useState("");
  const [note, setNote] = useState<string | null>(null);

  function go(address: string) {
    router.push(`/creator?address=${address.toLowerCase()}`);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {account && account !== current ? (
        <button
          type="button"
          onClick={() => go(account)}
          className="bg-accent hover:bg-accent-deep font-display px-4 py-2 text-base tracking-wide text-zinc-50"
        >
          Show my tokens
        </button>
      ) : null}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const v = value.trim();
          if (!ADDRESS.test(v)) return setNote("Paste a full 0x wallet address.");
          setNote(null);
          go(v);
        }}
      >
        <label htmlFor="creator-address" className="sr-only">
          Creator wallet address
        </label>
        <input
          id="creator-address"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="0x… creator wallet"
          spellCheck={false}
          autoComplete="off"
          className="border-ink-700 bg-ink-950 focus:border-accent w-56 border-2 px-3 py-2 font-mono text-xs text-zinc-100 focus:outline-none"
        />
        <button
          type="submit"
          className="bg-ink-800 font-display hover:bg-ink-700 px-4 py-2 text-base tracking-wide text-zinc-50"
        >
          Look up
        </button>
      </form>
      {note ? (
        <p role="status" className="text-pop w-full text-xs">
          {note}
        </p>
      ) : null}
    </div>
  );
}
