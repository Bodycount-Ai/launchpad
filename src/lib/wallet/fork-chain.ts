import { BASE_CHAIN_ID } from "@/lib/site";

/**
 * The local fork's chain id as the page may describe it: a safe positive integer other than Base's
 * chain id, else null ("no fork"). Describing a network grants nothing: every send is still checked
 * by the panels and by src/lib/wallet/rpc.ts, which refuse Base itself.
 */
export function validForkChainId(chainId: number | null | undefined): number | null {
  return typeof chainId === "number" &&
    Number.isSafeInteger(chainId) &&
    chainId > 0 &&
    chainId !== BASE_CHAIN_ID
    ? chainId
    : null;
}

/** True when the page is in fork mode and the wallet reports exactly the fork's chain id. */
export function isOnFork(chainId: string | null, forkChainId: number | null): boolean {
  return forkChainId !== null && chainId === String(forkChainId);
}

/** How a prepared trade's network reads on the page: Base mainnet for 8453, else the local fork. */
export function tradeNetworkLabel(chainId: number): string {
  return chainId === BASE_CHAIN_ID
    ? "Base mainnet (chain id 8453)"
    : `Local fork, chain id ${chainId}`;
}
