"use client";

import { useEffect, useSyncExternalStore } from "react";
import { createSolanaWalletStore, type SolanaWalletStore } from "@/lib/solana-wallet/store";
import { solanaWalletAppLinks } from "@/lib/wallet/open-in-app";

let shared: SolanaWalletStore | null = null;

export function useSolanaWallet() {
  shared ??= createSolanaWalletStore();
  const store = shared;
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );
  useEffect(() => store.start(), [store]);
  return { snapshot, store };
}

const noPath = () => () => {};
const getPath = () => `${window.location.pathname}${window.location.search}`;
const serverPath = () => null;
const getOrigin = () => window.location.origin;

function short(a: string) {
  return `${a.slice(0, 4)}…${a.slice(-4)}`;
}

/**
 * Connect a Solana wallet. In a phone browser with no wallet inside it, offers to open this same
 * page in Phantom or Solflare, whose own browsers have the wallet built in.
 */
export function SolanaWalletButton() {
  const { snapshot, store } = useSolanaWallet();
  const path = useSyncExternalStore(noPath, getPath, serverPath);
  const origin = useSyncExternalStore(noPath, getOrigin, serverPath);

  if (snapshot.account) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="bg-ink-950 rounded-lg px-3 py-2 font-mono text-zinc-50">
          {snapshot.wallet?.name} · {short(snapshot.account.address)}
        </span>
        <button
          type="button"
          onClick={() => void store.disconnect()}
          className="text-zinc-50 underline hover:text-zinc-200"
        >
          Disconnect
        </button>
      </div>
    );
  }

  if (snapshot.wallets.length > 0) {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          {snapshot.wallets.map((w) => (
            <button
              key={w.name}
              type="button"
              disabled={snapshot.phase === "connecting"}
              onClick={() => void store.connect(w)}
              className="bg-ink-950 font-display rounded-lg px-4 py-2 text-lg tracking-wide text-zinc-50 uppercase hover:bg-zinc-950 disabled:opacity-60"
            >
              Connect {w.name}
            </button>
          ))}
        </div>
        {snapshot.phase === "error" ? (
          <p className="text-sm text-zinc-50">The wallet didn&apos;t connect. Try again.</p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold text-zinc-50">
        No Solana wallet in this browser. Open this page in your wallet app instead:
      </p>
      <div className="flex flex-wrap gap-2">
        {solanaWalletAppLinks(path, origin).map((w) => (
          <a
            key={w.id}
            href={w.href}
            className="bg-ink-950 font-display rounded-lg px-4 py-2 text-lg tracking-wide text-zinc-50 uppercase hover:bg-zinc-950"
          >
            Open in {w.name}
          </a>
        ))}
      </div>
    </div>
  );
}
