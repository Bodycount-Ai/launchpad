"use client";

import { ErrorPanel } from "@/components/token/error-panel";
import { isOnFork } from "@/lib/wallet/fork-chain";
import { useForkChainId } from "./fork-mode";
import type { BalancesView } from "./use-balances";
import type { WalletController } from "@/lib/wallet/controller";

const button =
  "rounded-lg border border-ink-700 px-3 py-1.5 text-sm text-zinc-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50";

/**
 * The states where there is no balance to show, shared by the account page and the token page.
 * Returns null when `view` is ready. Nothing here ever shows a balance or a zero.
 */
export function BalanceNotice({
  view,
  controller,
  switching,
  onRefresh,
}: {
  view: BalancesView;
  controller: WalletController;
  switching: boolean;
  onRefresh: () => void;
}) {
  const forkChainId = useForkChainId();
  switch (view.state) {
    case "need-wallet":
      return (
        <p className="text-sm text-zinc-400">
          Connect a wallet with the button in the header to see balances. Nothing is read from your
          wallet until you connect.
        </p>
      );
    case "wrong-network":
      return (
        <div className="space-y-2 rounded-lg border border-amber-900/60 p-4 text-sm">
          {isOnFork(view.chainId, forkChainId) ? (
            <p className="text-zinc-300">
              Your wallet is on the local test fork (chain {view.chainId}). Balances are read on
              Base only, so your fork balance is not shown here. The sell panel shows the fork
              balance it read when you prepare a sell.
            </p>
          ) : (
            <p className="text-amber-300">
              Your wallet is on{" "}
              {view.chainId
                ? `another network (chain ${view.chainId})`
                : "a network it did not report"}
              . Balances are read on Base only.
            </p>
          )}
          <button
            type="button"
            className={button}
            disabled={switching}
            onClick={() => void controller.switchToBase()}
          >
            {switching ? "Waiting for your wallet…" : "Switch to Base"}
          </button>
        </div>
      );
    case "loading":
      return (
        <p role="status" className="text-sm text-zinc-400">
          Reading balances from your wallet…
        </p>
      );
    case "unverified":
      return (
        <ErrorPanel title="Balances not shown">
          <p>
            After reading, Bodycount could not confirm your wallet is still on Base, so none of the
            answers are trusted.
          </p>
          <button type="button" className={`${button} mt-2`} onClick={onRefresh}>
            Try again
          </button>
        </ErrorPanel>
      );
    case "changing":
      return (
        <ErrorPanel title="Balances not shown">
          <p>Your wallet&apos;s account or network kept changing while reading.</p>
          <button type="button" className={`${button} mt-2`} onClick={onRefresh}>
            Try again
          </button>
        </ErrorPanel>
      );
    case "ready":
      return null;
  }
}
