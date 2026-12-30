"use client";

import { createContext, useContext, type ReactNode } from "react";
import { validForkChainId } from "@/lib/wallet/fork-chain";

/**
 * The local fork's chain id when this server runs in fork mode (src/server/trade/fork.ts), else
 * null. It only changes words on the page (what the wallet's network is called, what to do next);
 * it enables nothing.
 */
const ForkChainContext = createContext<number | null>(null);
/**
 * True when this server prepares Base mainnet trades (src/server/trade/mainnet.ts). Like the fork
 * chain id, it only changes words on the page; every send is still checked by the panels, the
 * wallet controller and src/lib/wallet/rpc.ts.
 */
const MainnetTradingContext = createContext(false);

export function ForkChainProvider({
  chainId,
  mainnetTrading = false,
  children,
}: {
  chainId: number | null;
  mainnetTrading?: boolean;
  children: ReactNode;
}) {
  const forkChainId = validForkChainId(chainId);
  return (
    <ForkChainContext.Provider value={forkChainId}>
      <MainnetTradingContext.Provider value={forkChainId === null && mainnetTrading === true}>
        {children}
      </MainnetTradingContext.Provider>
    </ForkChainContext.Provider>
  );
}

export function useForkChainId(): number | null {
  return useContext(ForkChainContext);
}

export function useMainnetTrading(): boolean {
  return useContext(MainnetTradingContext);
}
