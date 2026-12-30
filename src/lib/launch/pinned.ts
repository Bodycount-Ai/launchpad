/**
 * Pinned Clanker v5 contracts and selectors the browser checks before a wallet is asked to send a
 * launch or a fee claim. They must equal the server registry (src/server/trade/registry.ts) and the
 * server verifier (launch-verify.ts); pinned.test.ts checks that.
 */
export const PINNED_FACTORY_ADDRESS = "0x572e88d3cd7f23e4241eb6cedd96667271bf09a0";
export const PINNED_FEE_ESCROW_ADDRESS = "0x5dd237d1f716c65426ccd2fae82b95109825fa61";
export const CREATE_LAUNCH_SELECTOR = "0xcdfe9b7c";
export const CLAIM_FOR_SELECTOR = "0xb4ba9e11";
/** No launch fee above this is ever sent. Equal to the server's MAX_LAUNCH_FEE_WEI. */
export const MAX_LAUNCH_VALUE_WEI = BigInt("134000000000000"); // 0.000134 ETH, about $0.20
/** 1% in the launch's tax scale. */
export const LAUNCH_RATE_PER_PERCENT = BigInt(1_000_000);
/**
 * Bodycount's platform fee (owner decision, 21 Dec 2026): every launch made here sets Clanker's
 * integrator share to this percent of the tax left after Clanker's fee, paid to the owner's wallet
 * below. The creator keeps the rest (100% minus this). Fixed here so the server verifier and the
 * browser's own check agree; nothing from Clanker, the URL or a wallet can change it.
 */
export const PLATFORM_FEE_SHARE_PERCENT = 20;
/** The owner's wallet that receives the platform fee (the integrator fee recipient). */
export const PLATFORM_FEE_RECIPIENT = "0xd3c3c1807ef8485f9e2f1f36f6f3e97a029ef6c0";
/** The creator's share of the tax left after Clanker's fee, in percent. */
export const CREATOR_SHARE_PERCENT = 100 - PLATFORM_FEE_SHARE_PERCENT;
/** Word positions inside the `createLaunch` tuple head (word 0 of the calldata is its offset). */
export const LAUNCH_WORDS = {
  tupleOffset: 0,
  creator: 1,
  quoteToken: 7,
  buyTaxRate: 13,
  sellTaxRate: 14,
  creatorShare: 15,
  burnShare: 16,
  dividendShare: 17,
  integratorShare: 18,
  creatorFeeRecipient: 20,
  integratorFeeRecipient: 21,
} as const;

/** The 16-byte marker that ends an ERC-8021 attribution suffix ("8021" eight times). */
export const ERC8021_MARKER = "80218021802180218021802180218021";
/** The longest attribution suffix accepted, in bytes (codes, length byte, schema byte, marker). */
export const MAX_ATTRIBUTION_BYTES = 64;

/**
 * Clanker's launch API appends an ERC-8021 attribution suffix (its builder code) after the ABI
 * encoding of `createLaunch`, as seen in a live answer on 17 Dec 2026: ASCII codes, one byte with
 * their length, schema byte 0x00, then the marker. The contract ignores bytes after the encoding.
 * This splits calldata into the encoding and the suffix's codes, accepting only that exact shape
 * (schema 0, printable ASCII codes, at most MAX_ATTRIBUTION_BYTES). Calldata with no marker has no
 * suffix. Anything else is malformed (`null`), so nothing hides behind the encoding.
 */
export function splitAttribution(data: string): { body: string; codes: string | null } | null {
  if (!/^0x[0-9a-fA-F]*$/.test(data) || data.length % 2 !== 0) return null;
  const hex = data.slice(2).toLowerCase();
  if (!hex.endsWith(ERC8021_MARKER)) return { body: data.toLowerCase(), codes: null };
  const head = hex.slice(0, hex.length - ERC8021_MARKER.length);
  if (head.length < 4 || head.slice(-2) !== "00") return null;
  const length = parseInt(head.slice(-4, -2), 16);
  const total = length + 2 + ERC8021_MARKER.length / 2;
  if (length < 1 || total > MAX_ATTRIBUTION_BYTES) return null;
  const codesHex = head.slice(-4 - length * 2, -4);
  if (codesHex.length !== length * 2) return null;
  let codes = "";
  for (let i = 0; i < codesHex.length; i += 2) {
    const c = parseInt(codesHex.slice(i, i + 2), 16);
    if (c < 0x21 || c > 0x7e) return null;
    codes += String.fromCharCode(c);
  }
  const body = hex.slice(0, hex.length - total * 2);
  return { body: `0x${body}`, codes };
}
