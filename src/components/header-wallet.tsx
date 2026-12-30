"use client";

import { usePathname } from "next/navigation";
import { WalletButton } from "@/components/wallet/wallet-button";
import { useSolanaWallet } from "@/components/solana/solana-wallet";

/** Pages that are only about Solana. Everywhere else the header stays on Base. */
const SOLANA_ONLY = /^\/(?:solana|solana-setup|launch\/solana)(?:\/|$)/;

export function isSolanaOnlyPath(pathname: string | null): boolean {
  return pathname !== null && SOLANA_ONLY.test(pathname);
}

function short(a: string) {
  return `${a.slice(0, 4)}…${a.slice(-4)}`;
}

/**
 * The header's network label and wallet. On the Solana-only pages it shows the Solana wallet and
 * never starts the Base wallet: a wallet app such as Phantom also has an Ethereum side, and the
 * Base button would connect that and call it the wrong network, which reads as Solana failing.
 */
export function HeaderWallet({
  forkChainId,
  mainnetTrading,
}: {
  forkChainId: number | null;
  mainnetTrading: boolean;
}) {
  const onSolana = isSolanaOnlyPath(usePathname());
  if (onSolana) return <SolanaHeader />;
  return (
    <>
      <span
        className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs md:inline-flex ${
          forkChainId === null
            ? "border-ink-700 text-zinc-400"
            : "border-amber-700/60 bg-amber-950/40 text-amber-300"
        }`}
      >
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full ${forkChainId === null ? "bg-accent" : "bg-amber-400"}`}
        />
        {forkChainId !== null
          ? `Local fork test mode · chain ${forkChainId}`
          : mainnetTrading
            ? "Base · live"
            : "Base · read-only"}
      </span>
      <WalletButton />
    </>
  );
}

function SolanaHeader() {
  const { snapshot, store } = useSolanaWallet();
  const first = snapshot.wallets[0];
  return (
    <>
      <span className="border-ink-700 hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs text-zinc-400 md:inline-flex">
        <span aria-hidden="true" className="bg-accent h-1.5 w-1.5 rounded-full" />
        Solana
      </span>
      {snapshot.account ? (
        <span className="border-ink-600 bg-ink-850 rounded-lg border px-3 py-2 font-mono text-sm text-zinc-100">
          <span className="sr-only">Solana wallet connected: </span>
          {snapshot.wallet?.name} · {short(snapshot.account.address)}
        </span>
      ) : first ? (
        <button
          type="button"
          disabled={snapshot.phase === "connecting"}
          onClick={() => void store.connect(first)}
          className="bg-accent rounded-lg px-3.5 py-2 text-sm font-bold text-zinc-50 hover:brightness-110 disabled:opacity-60"
        >
          Connect {first.name}
        </button>
      ) : null}
    </>
  );
}
