/**
 * What the BROWSER knows about the one transaction it may ever ask a wallet to send (Phase 4.5b
 * PR A): an exact-input ETH buy through the pinned Uniswap Universal Router, in this app's one
 * calldata layout. These are copies of the server's pinned values (src/server/trade/registry.ts and
 * swap-encode.ts), so the wallet module can refuse anything else without importing server code.
 * router.test.ts fails the build if a copy ever differs from the server's value.
 */

/** The pinned Universal Router, lower-case. The only `to` a buy may have. */
export const PINNED_ROUTER_ADDRESS = "0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40";
/** `execute(bytes,bytes[],uint256)`, the only function a buy may call. */
export const ROUTER_EXECUTE_SELECTOR = "0x3593564c";
/** Every buy is exactly this long: "0x", the selector and 35 ABI words. */
export const BUY_CALLDATA_HEX_LENGTH = 2 + (4 + 35 * 32) * 2;
/** The most ETH one buy may carry, in wei: the server policy's hard ceiling (10 ETH). */
export const MAX_BUY_VALUE_WEI = BigInt("10000000000000000000");

/**
 * Phase 4.5b PR C: what the browser knows about a SELL and its two exact approvals. Copies of the
 * server's pinned values, checked in router.test.ts like the ones above.
 */
/** The pinned Uniswap Permit2, lower-case: the only spender of a token approval. */
export const PINNED_PERMIT2_ADDRESS = "0x000000000022d473030f116ddee9f6b43ac78ba3";
/** The ERC-20 approve selector, for (address spender, uint256 amount). */
export const TOKEN_APPROVE_SELECTOR = "0x095ea7b3";
/** Permit2's on-chain approve selector, for (token, spender, uint160 amount, uint48 expiration). */
export const PERMIT2_APPROVE_SELECTOR = "0x87517c45";
/** How long a Permit2 approval for one sell lasts, from the pinned block's timestamp (30 min). */
export const PERMIT2_APPROVAL_SECONDS = 1_800;
/** Word positions of a sell in the shared 35-word layout (after the selector). */
export const SELL_WORDS = {
  key0: 18,
  key1: 19,
  zeroForOne: 23,
  amountIn: 24,
  settleCurrency: 30,
  settleMax: 31,
  takeCurrency: 33,
} as const;
