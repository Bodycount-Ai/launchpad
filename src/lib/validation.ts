import { hasHiddenCharacters } from "./sanitize";

/** Validators for untrusted input (query strings, path params, upstream data). */

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** True for a 20-byte hex address. Does not verify the EIP-55 checksum. */
export function isEvmAddress(value: unknown): value is `0x${string}` {
  return typeof value === "string" && EVM_ADDRESS.test(value);
}

/** Lower-cased address, or null when invalid. Use for cache keys and comparisons. */
export function normalizeAddress(value: unknown): `0x${string}` | null {
  return isEvmAddress(value) ? (value.toLowerCase() as `0x${string}`) : null;
}

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/** Lower-cased 32-byte transaction hash, or null when invalid. */
export function normalizeTxHash(value: unknown): `0x${string}` | null {
  return typeof value === "string" && TX_HASH.test(value)
    ? (value.toLowerCase() as `0x${string}`)
    : null;
}

/**
 * Parse a whole-number query parameter within [min, max]. Accepts only canonical decimal digits:
 * rejects "1e3", "0x10", " 5", "5.5", and leading zeros such as "007" (so one value has exactly
 * one spelling and cache keys cannot be duplicated). Returns null when invalid or absent.
 */
export function parseBoundedInt(value: string | null | undefined, min: number, max: number) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,8})$/.test(value)) return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

/** Accept a value only if it is one of the allowed literals. */
export function parseEnum<const T extends readonly string[]>(
  value: string | null | undefined,
  allowed: T,
): T[number] | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T[number])
    : null;
}

/** Free-text search terms: trimmed, length-bounded, no control, bidi or invisible characters. */
export function parseSearchQuery(value: string | null | undefined, maxLength = 100) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > maxLength ||
    hasAsciiControl(trimmed) ||
    hasHiddenCharacters(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

/** Search is single-line text: reject every ASCII control character, including tab, LF and CR. */
function hasAsciiControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
