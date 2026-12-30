"use client";

import { useEffect, useMemo, useState } from "react";
import { loadBalances, type BalanceData } from "@/lib/wallet/balances";
import { useWallet } from "./wallet-context";

export type BalancesView =
  | { state: "need-wallet" }
  | { state: "wrong-network"; chainId: string | null }
  | { state: "loading" }
  | { state: "ready"; data: BalanceData }
  /** The network could not be re-confirmed after reading, so nothing is shown. */
  | { state: "unverified" }
  /** The wallet's account or network kept changing, so nothing settled. */
  | { state: "changing" };

/** How many times one trigger restarts a read that was overtaken by a wallet change. */
const MAX_ATTEMPTS = 3;

/** Page-wide signal that a buy or sell confirmed on the chain, so shown balances are out of date. */
export const BALANCES_CHANGED_EVENT = "bodycount:balances-changed";

/**
 * Tells every balance shown on this page to read again (the same approved reads as any other
 * trigger). It sends nothing and carries no data: each hook re-reads for its own account and chain.
 */
export function announceBalancesChanged() {
  window.dispatchEvent(new CustomEvent(BALANCES_CHANGED_EVENT));
}

/**
 * Balances for the connected account, read through the wallet. Reads start when the account,
 * network or token list changes (and on `refresh`, or after a buy or sell confirms on this page),
 * never on a timer. A result is shown only if it
 * belongs to the account, chain and token list currently selected; anything older is dropped, and
 * a read that a wallet change overtook is restarted (up to MAX_ATTEMPTS) or reported as "changing".
 */
export function useBalances(tokens: readonly string[], includeEth: boolean) {
  const { snapshot, controller } = useWallet();
  const tokensKey = tokens.join(",");
  const list = useMemo(() => (tokensKey ? tokensKey.split(",") : []), [tokensKey]);
  const [nonce, setNonce] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    view: Exclude<BalancesView, { state: "need-wallet" | "wrong-network" | "loading" }>;
  } | null>(null);

  const connected = snapshot.phase === "connected" && snapshot.account !== null;
  const onBase = snapshot.network === "base";
  const key = `${snapshot.account}|${snapshot.chainId}|${tokensKey}|${includeEth}`;

  useEffect(() => {
    if (!connected || !onBase) return;
    let cancelled = false;
    void (async () => {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const session = controller.beginRead();
        if (!session) return;
        const outcome = await loadBalances(session, list, { includeEth });
        if (cancelled) return;
        if (outcome.kind === "ok")
          return setResult({ key, view: { state: "ready", data: outcome.data } });
        if (outcome.kind === "unverified") return setResult({ key, view: { state: "unverified" } });
      }
      if (!cancelled) setResult({ key, view: { state: "changing" } });
    })();
    return () => {
      cancelled = true;
    };
  }, [key, nonce, connected, onBase, controller, list, includeEth]);

  // A confirmed buy or sell on this page changes the balances, so read them again.
  useEffect(() => {
    const onChanged = () => {
      setResult(null);
      setNonce((n) => n + 1);
    };
    window.addEventListener(BALANCES_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(BALANCES_CHANGED_EVENT, onChanged);
  }, []);

  let view: BalancesView;
  if (!connected) view = { state: "need-wallet" };
  else if (!onBase) view = { state: "wrong-network", chainId: snapshot.chainId };
  else if (result && result.key === key) view = result.view;
  else view = { state: "loading" };

  return {
    view,
    snapshot,
    controller,
    refresh: () => {
      setResult(null);
      setNonce((n) => n + 1);
    },
  };
}
