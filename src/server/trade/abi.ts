import "server-only";

import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import type { Hex } from "viem";

/**
 * The only ABI fragments the registry reads, as human-readable signatures checked against the
 * Sourcify-verified ABIs of the pinned contracts (Phase 4.0). Every function here is `view`:
 * nothing in this file can encode a state-changing call. Encoding and decoding is viem's; the
 * results are still validated by resolve.ts (a decoded value is not a trusted value).
 */
export const factoryAbi = parseAbi([
  "function hook() view returns (address)",
  "function poolManager() view returns (address)",
  "function tickSpacing() view returns (int24)",
  "function isLaunchToken(address token) view returns (bool)",
  "function creatorRights(address token) view returns ((address originalCreator, address currentCreator, address pendingCreator, address creatorFeeRecipient, bytes32 poolId, bool metadataEditable) rights)",
]);

export const hookAbi = parseAbi([
  "function factory() view returns (address)",
  "function poolManager() view returns (address)",
  "function feeEscrow() view returns (address)",
  "function wired() view returns (bool)",
  "function RATE_SCALE() view returns (uint256)",
  "function poolConfig(bytes32 poolId) view returns (bool initialized, bool tokenIsCurrency0, address token, address quoteToken, address currentCreator, address creatorFeeRecipient, (uint32 protocolTaxShare, uint32 minimumProtocolFeeRate, uint32 maximumProtocolFeeRate, address protocolFeeRecipient) protocolFeeConfiguration, (uint32 startTotalFeeRate, uint32 windowSeconds) antiSnipeConfiguration, uint48 launchTime, bool antiSnipeEnabled, address integratorFeeRecipient, address dividend, (uint32 buyTaxRate, uint32 sellTaxRate, uint32 creatorAllocationShare, uint32 burnAllocationShare, uint32 dividendAllocationShare, uint32 integratorAllocationShare, uint256 minimumDividendHolding) taxConfiguration)",
  "function effectiveFeeRates(bytes32 poolId, bool isBuy) view returns ((uint256 quoteRate, uint256 burnRate, uint256 protocolRate, uint256 creatorRate, uint256 dividendRate, uint256 integratorRate, uint256 surchargeRate) rate, bool exactOutputRestricted)",
]);

export const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
  "function getTickLiquidity(bytes32 poolId, int24 tick) view returns (uint128 liquidityGross, int128 liquidityNet)",
]);

/** The two Clanker tax-token getters that say whether transfers call a dividend tracker. */
export const taxTokenAbi = parseAbi([
  "function dividend() view returns (address)",
  "function dividendsEnabled() view returns (bool)",
]);

/**
 * The Uniswap v4 Quoter (Sourcify `match`, not `exact_match`; pinned by code hash, see
 * docs/TRADE-QUOTES.md). `quoteExactInputSingle` is declared nonpayable because that is its ABI,
 * but it is only ever sent as `eth_call`, which cannot change state: the Quoter runs the swap
 * inside the PoolManager and reverts with the result, which it decodes into this return value.
 */
export const quoterAbi = parseAbi([
  "function poolManager() view returns (address)",
  "function quoteExactInputSingle(((address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks) poolKey, bool zeroForOne, uint128 exactAmount, bytes hookData) params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

export const erc20Abi = parseAbi(["function decimals() view returns (uint8)"]);

/**
 * The token's own name and symbol, read for DISPLAY only (a new token's page before Clanker lists
 * it). They decide nothing: a token can return any text here, so it is sanitised before it is shown
 * and never used to identify or verify a token.
 */
export const erc20MetaAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
]);

/**
 * The two ERC-20 reads a sell preview makes about the (unauthenticated) sender: how many tokens it
 * holds, and how many it lets Permit2 move. Both are `view`; nothing here can approve anything.
 */
export const erc20ReadAbi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

/**
 * Permit2's allowance record for (owner, token, spender), read only (AllowanceTransfer.sol
 * `allowance`, a public mapping getter). The Universal Router moves a seller's tokens with
 * `permit2.transferFrom`, which needs this amount and an unexpired `expiration`. No Permit2
 * function that approves, permits or transfers is declared here.
 */
export const permit2ReadAbi = parseAbi([
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);

export const multicall3Abi = parseAbi([
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)",
]);

export interface BatchCall {
  target: `0x${string}`;
  callData: Hex;
}

/**
 * Calldata for Multicall3.aggregate3 with `allowFailure: true` on every call, so one failing read
 * cannot hide the others (each result carries its own success flag). Multicall3 is a pinned
 * registry contract; this is a read-only batch and carries no value.
 */
export function encodeBatch(calls: readonly BatchCall[]): Hex {
  return encodeFunctionData({
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [calls.map((c) => ({ target: c.target, allowFailure: true, callData: c.callData }))],
  });
}

export interface BatchResult {
  success: boolean;
  returnData: Hex;
}

export function decodeBatch(data: Hex): BatchResult[] {
  const out = decodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", data });
  return out.map((r) => ({ success: r.success, returnData: r.returnData }));
}

/**
 * The ONE state-changing function this app can encode: Universal Router `execute`, used only to
 * build calldata that is verified and then SIMULATED by `eth_call` (never signed or sent in this
 * phase). The router address is the pinned registry entry; `executeSigned`, `execute` without a
 * deadline and every other router function are deliberately absent.
 */
export const universalRouterAbi = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
]);
