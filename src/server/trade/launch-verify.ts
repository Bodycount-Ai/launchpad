import "server-only";

import { decodeEventLog, decodeFunctionData, encodeFunctionData, type Abi, type Hex } from "viem";
import {
  PLATFORM_FEE_RECIPIENT,
  PLATFORM_FEE_SHARE_PERCENT,
  splitAttribution,
} from "@/lib/launch/pinned";
import { REGISTRY } from "./registry";

/**
 * Checks on the launch transaction Clanker's launch API prepares (POST /api/launches/prepare),
 * before the browser may ask a wallet to send it. ABI items copied from clanker-sdk 5.1.1
 * (`TaxRWAERC20LaunchpadFactory_abi`, `FeeEscrow_abi`); the factory and escrow addresses are the
 * registry's, which match the SDK's `TAX_ADDRESSES[8453]`.
 */
export const LAUNCH_ABI = [
  {
    type: "function",
    name: "createLaunch",
    stateMutability: "payable",
    inputs: [
      {
        name: "launchParams",
        type: "tuple",
        components: [
          { name: "creator", type: "address" },
          {
            name: "feeSlots",
            type: "tuple[]",
            components: [
              { name: "recipient", type: "address" },
              { name: "admin", type: "address" },
              { name: "relativeWeightBps", type: "uint16" },
              { name: "isCreator", type: "bool" },
            ],
          },
          { name: "tokenName", type: "string" },
          { name: "tokenSymbol", type: "string" },
          { name: "tokenContractURI", type: "string" },
          { name: "creatorSalt", type: "bytes32" },
          { name: "quoteToken", type: "address" },
          { name: "expectedConfigVersion", type: "uint64" },
          { name: "deadline", type: "uint64" },
          { name: "metadataEditable", type: "bool" },
          { name: "metadataKeys", type: "string[]" },
          { name: "metadataValues", type: "string[]" },
          {
            name: "taxConfiguration",
            type: "tuple",
            components: [
              { name: "buyTaxRate", type: "uint32" },
              { name: "sellTaxRate", type: "uint32" },
              { name: "creatorAllocationShare", type: "uint32" },
              { name: "burnAllocationShare", type: "uint32" },
              { name: "dividendAllocationShare", type: "uint32" },
              { name: "integratorAllocationShare", type: "uint32" },
              { name: "minimumDividendHolding", type: "uint256" },
            ],
          },
          { name: "creatorFeeRecipient", type: "address" },
          { name: "integratorFeeRecipient", type: "address" },
          { name: "antiSnipeEnabled", type: "bool" },
        ],
      },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "nativeLaunchFee",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "event",
    name: "Launched",
    anonymous: false,
    inputs: [
      { name: "token", type: "address", indexed: true },
      { name: "poolId", type: "bytes32", indexed: true },
      { name: "originalCreator", type: "address", indexed: true },
      { name: "quoteToken", type: "address", indexed: false },
      { name: "launchSupply", type: "uint256", indexed: false },
      { name: "tickSpacing", type: "int24", indexed: false },
    ],
  },
] as const satisfies Abi;

export const ESCROW_ABI = [
  {
    type: "function",
    name: "owed",
    stateMutability: "view",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "currency", type: "address" },
    ],
    outputs: [{ name: "claimableAmount", type: "uint256" }],
  },
  {
    type: "function",
    name: "claimFor",
    stateMutability: "nonpayable",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "currency", type: "address" },
    ],
    outputs: [],
  },
] as const satisfies Abi;

/** `createLaunch(...)` selector (clanker-sdk 5.1.1). */
export const CREATE_LAUNCH_SELECTOR = "0xcdfe9b7c";
/** `claimFor(address,address)` and `owed(address,address)` selectors. */
export const CLAIM_FOR_SELECTOR = "0xb4ba9e11";
export const OWED_SELECTOR = "0x28079e4a";
export const NATIVE_LAUNCH_FEE_CALLDATA = "0x5a449523";

/** The launch scale for taxes and shares in `taxConfiguration`: 1% is 1,000,000. */
export const LAUNCH_RATE_SCALE_PER_PERCENT = BigInt(1_000_000);
/**
 * No launch fee above this is ever sent: 0.000134 ETH, about $0.20 at $1,489 per ETH (17 Dec 2026).
 * The owner's limit is in US dollars; this figure is fixed in ETH, so it moves with the ETH price.
 * The factory's nativeLaunchFee() read 0 on 18 Dec 2026 (see docs/LAUNCH.md).
 */
export const MAX_LAUNCH_FEE_WEI = BigInt("134000000000000"); // 0.000134 ETH

/** 100% creator share of the tax left after Clanker's fee (1% = 1,000,000). */
export const CREATOR_SHARE_ALL = BigInt(100) * LAUNCH_RATE_SCALE_PER_PERCENT;
/** Bodycount's integrator share on the same scale (PLATFORM_FEE_SHARE_PERCENT). */
export const PLATFORM_SHARE = BigInt(PLATFORM_FEE_SHARE_PERCENT) * LAUNCH_RATE_SCALE_PER_PERCENT;

const ZERO = "0x0000000000000000000000000000000000000000";
const lower = (a: string) => a.toLowerCase();

export interface LaunchExpectation {
  creator: `0x${string}`;
  name: string;
  symbol: string;
  buyTaxPercent: number;
  sellTaxPercent: number;
  nowSeconds: number;
  /**
   * True for the final transaction: the integrator share must be Bodycount's platform share paid to
   * PLATFORM_FEE_RECIPIENT and the creator share the rest. False (Clanker's own answer): no
   * integrator share and a 100% creator share.
   */
  platformFee?: boolean;
}

export type LaunchCheck =
  | {
      ok: true;
      deadline: number;
      imageUrl: string | null;
      /** The ERC-8021 attribution codes Clanker appended, if any (its builder code). */
      attribution: string | null;
    }
  | { ok: false; problem: string };

/**
 * Decode Clanker's prepared call and check it does exactly what the person reviewed: the pinned
 * v5 factory, `createLaunch`, their address as creator, the reviewed name, symbol and taxes, an ETH
 * pair, every fee slot paying them and administered by them, a 100% creator share and no integrator share
 * (or, with `platformFee`, Bodycount's platform share to its pinned wallet and the rest to them), no burn or dividend share, a deadline still ahead,
 * and a fee within the cap equal to the value sent. Any difference refuses the launch.
 */
export function checkLaunchCall(
  call: { to: string; value: bigint; data: string },
  want: LaunchExpectation,
): LaunchCheck {
  const fail = (problem: string): LaunchCheck => ({ ok: false, problem });
  if (lower(call.to) !== lower(REGISTRY.factory.address)) return fail("target");
  if (
    !/^0x[0-9a-fA-F]*$/.test(call.data) ||
    !call.data.toLowerCase().startsWith(CREATE_LAUNCH_SELECTOR)
  ) {
    return fail("function");
  }
  if (call.value < BigInt(0) || call.value > MAX_LAUNCH_FEE_WEI) return fail("value");
  // Clanker appends an ERC-8021 attribution suffix; only that exact shape may follow the encoding.
  const split = splitAttribution(call.data);
  if (!split) return fail("encoding");
  let p;
  try {
    const decoded = decodeFunctionData({ abi: LAUNCH_ABI, data: split.body as Hex });
    if (decoded.functionName !== "createLaunch") return fail("function");
    p = decoded.args[0];
    // Re-encoding must give the same bytes: nothing else trailing, no non-canonical encoding.
    const again = encodeFunctionData({ abi: LAUNCH_ABI, functionName: "createLaunch", args: [p] });
    if (again.toLowerCase() !== split.body) return fail("encoding");
  } catch {
    return fail("decode");
  }
  const creator = lower(want.creator);
  // Clanker's API leaves `creator` as the zero address (live answer, 17 Dec 2026), and the
  // factory then takes the sender; the receipt's Launched event must name the sender as the
  // original creator before the app reports the launch (launchedTokenFromLogs).
  if (lower(p.creator) !== creator && lower(p.creator) !== ZERO) return fail("creator");
  if (p.tokenName !== want.name) return fail("name");
  if (p.tokenSymbol !== want.symbol) return fail("symbol");
  if (lower(p.quoteToken) !== ZERO) return fail("quote");
  if (p.feeSlots.length < 1 || p.feeSlots.length > 7) return fail("fee_slots");
  let weight = 0;
  let creatorSlots = 0;
  for (const slot of p.feeSlots) {
    if (lower(slot.recipient) !== creator) return fail("fee_recipient");
    // The slot's admin can change its recipient after launch, so it must be the creator too.
    if (lower(slot.admin) !== creator) return fail("fee_admin");
    if (slot.isCreator) creatorSlots += 1;
    weight += slot.relativeWeightBps;
  }
  if (creatorSlots !== 1 || weight !== 10_000) return fail("fee_slots");
  if (lower(p.creatorFeeRecipient) !== creator) return fail("creator_fee_recipient");
  const t = p.taxConfiguration;
  const integratorShare = want.platformFee ? PLATFORM_SHARE : BigInt(0);
  if (BigInt(t.integratorAllocationShare) !== integratorShare) return fail("integrator");
  if (want.platformFee && lower(p.integratorFeeRecipient) !== PLATFORM_FEE_RECIPIENT) {
    return fail("integrator_recipient");
  }
  if (t.burnAllocationShare !== 0 || t.dividendAllocationShare !== 0) return fail("shares");
  // The creator keeps the post-Clanker-fee tax that the platform share leaves (same scale as rates).
  if (BigInt(t.creatorAllocationShare) !== CREATOR_SHARE_ALL - integratorShare) {
    return fail("creator_share");
  }
  const pct = (n: number) => BigInt(n) * LAUNCH_RATE_SCALE_PER_PERCENT;
  if (BigInt(t.buyTaxRate) !== pct(want.buyTaxPercent)) return fail("buy_tax");
  if (BigInt(t.sellTaxRate) !== pct(want.sellTaxPercent)) return fail("sell_tax");
  const deadline = Number(p.deadline);
  if (!Number.isSafeInteger(deadline) || deadline <= want.nowSeconds + 60) return fail("deadline");
  let imageUrl: string | null = null;
  p.metadataKeys.forEach((k, i) => {
    if (k === "image" && typeof p.metadataValues[i] === "string") imageUrl = p.metadataValues[i];
  });
  return { ok: true, deadline, imageUrl, attribution: split.codes };
}

/**
 * Clanker's prepared `createLaunch` calldata with Bodycount's platform fee added: the integrator
 * share set to PLATFORM_SHARE paid to PLATFORM_FEE_RECIPIENT, and the creator share lowered by the
 * same amount. Every other field, and Clanker's ERC-8021 attribution suffix, stays byte for byte.
 * Call only on calldata `checkLaunchCall` accepted, then check the result again with
 * `platformFee: true`. Null when the calldata cannot be read.
 */
export function withPlatformFee(data: string): `0x${string}` | null {
  const lowered = data.toLowerCase();
  const split = splitAttribution(lowered);
  if (!split) return null;
  try {
    const decoded = decodeFunctionData({ abi: LAUNCH_ABI, data: split.body as Hex });
    if (decoded.functionName !== "createLaunch") return null;
    const p = decoded.args[0];
    const body = encodeFunctionData({
      abi: LAUNCH_ABI,
      functionName: "createLaunch",
      args: [
        {
          ...p,
          taxConfiguration: {
            ...p.taxConfiguration,
            creatorAllocationShare: Number(CREATOR_SHARE_ALL - PLATFORM_SHARE),
            integratorAllocationShare: Number(PLATFORM_SHARE),
          },
          integratorFeeRecipient: PLATFORM_FEE_RECIPIENT,
        },
      ],
    });
    const suffix = lowered.slice(split.body.length);
    return `${body.toLowerCase()}${suffix}` as `0x${string}`;
  } catch {
    return null;
  }
}

/** Calldata for the fee escrow's `claimFor(recipient, ETH)`; the wallet re-checks it. */
export function claimForEthCalldata(recipient: `0x${string}`): Hex {
  return encodeFunctionData({ abi: ESCROW_ABI, functionName: "claimFor", args: [recipient, ZERO] });
}

/** Calldata for `owed(recipient, ETH)`. */
export function owedEthCalldata(recipient: `0x${string}`): Hex {
  return encodeFunctionData({ abi: ESCROW_ABI, functionName: "owed", args: [recipient, ZERO] });
}

/** The launched token's address from a receipt's logs: only the pinned factory's `Launched`. */
export function launchedTokenFromLogs(
  logs: readonly { address: string; topics: readonly string[]; data: string }[],
  creator: string,
): `0x${string}` | null {
  for (const log of logs) {
    if (lower(log.address) !== lower(REGISTRY.factory.address)) continue;
    try {
      const ev = decodeEventLog({
        abi: LAUNCH_ABI,
        data: log.data as Hex,
        topics: log.topics as [Hex, ...Hex[]],
      });
      if (ev.eventName === "Launched" && lower(ev.args.originalCreator) === lower(creator)) {
        return lower(ev.args.token) as `0x${string}`;
      }
    } catch {
      // not a Launched event
    }
  }
  return null;
}
