/**
 * Shared Solana helpers for Bodycount AI's Solana side (owner decision 29 Dec 2026: "Build it").
 * Solana addresses are base58 and case-sensitive, so they are never lower-cased like Base ones.
 */

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Decoded length of a base58 string, or -1 when it is not base58. */
function base58Length(s: string): number {
  if (!BASE58.test(s)) return -1;
  let bytes: number[] = [];
  for (const ch of s) {
    let carry = ALPHABET.indexOf(ch);
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  bytes = bytes.concat(new Array<number>(zeros).fill(0));
  return bytes.length;
}

/** A Solana account address: base58 for exactly 32 bytes. */
export function isSolanaAddress(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 32 &&
    value.length <= 44 &&
    base58Length(value) === 32
  );
}

/** A Solana transaction signature: base58 for exactly 64 bytes. */
export function isSolanaSignature(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 64 &&
    value.length <= 88 &&
    base58Length(value) === 64
  );
}

export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

/** Smash and Ghost it for a Solana coin open Jupiter, like Uniswap for a Base coin. */
export const SOLANA_TRADE_SITE_NAME = "Jupiter";
export const SOLANA_TRADE_SITE_HOST = "jup.ag";

/** Jupiter's swap screen with SOL in and this coin out (checked on jup.ag, 29 Dec 2026). */
export function solanaBuyUrl(mint: unknown): string | null {
  return isSolanaAddress(mint)
    ? `https://${SOLANA_TRADE_SITE_HOST}/swap?sell=${WRAPPED_SOL_MINT}&buy=${mint}`
    : null;
}

/** Jupiter's swap screen with this coin in and SOL out. */
export function solanaSellUrl(mint: unknown): string | null {
  return isSolanaAddress(mint)
    ? `https://${SOLANA_TRADE_SITE_HOST}/swap?sell=${mint}&buy=${WRAPPED_SOL_MINT}`
    : null;
}

export const SOLANA_EXPLORER_NAME = "Solscan";

export function solanaExplorerTokenUrl(mint: unknown): string | null {
  return isSolanaAddress(mint) ? `https://solscan.io/token/${mint}` : null;
}

export function solanaExplorerTxUrl(signature: unknown): string | null {
  return isSolanaSignature(signature) ? `https://solscan.io/tx/${signature}` : null;
}

/** "Base" or "Solana": which chain a coin lives on. Base coins are 0x addresses. */
export type CoinChain = "base" | "solana";

export function chainOfAddress(address: string): CoinChain {
  return address.startsWith("0x") ? "base" : "solana";
}
