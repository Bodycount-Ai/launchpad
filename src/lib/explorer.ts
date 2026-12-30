import { normalizeAddress, normalizeTxHash } from "./validation";

/**
 * Block-explorer links for Base. The ONLY external destination built from on-chain identifiers:
 * one fixed https host, and a path made solely from a validated address or transaction hash, so
 * no upstream text can change where a link goes. Anything that does not validate gets no link
 * (callers then show plain text). Use EXPLORER_LINK_PROPS on the `<a>`.
 */
export const EXPLORER_HOST = "basescan.org";
export const EXPLORER_NAME = "BaseScan";

/** noopener and noreferrer: the explorer learns nothing about the visitor's session. */
export const EXPLORER_LINK_PROPS = {
  target: "_blank",
  rel: "noopener noreferrer",
} as const;

export function explorerAddressUrl(address: unknown): string | null {
  const a = normalizeAddress(address);
  return a ? `https://${EXPLORER_HOST}/address/${a}` : null;
}

export function explorerTxUrl(hash: unknown): string | null {
  const h = normalizeTxHash(hash);
  return h ? `https://${EXPLORER_HOST}/tx/${h}` : null;
}
