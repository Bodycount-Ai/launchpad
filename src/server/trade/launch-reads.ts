import "server-only";

import { decodeFunctionResult, encodeFunctionData, keccak256 } from "viem";
import { erc20MetaAbi } from "./abi";
import type { ChainReader, ChainSnapshot } from "./reader";
import {
  ESCROW_ABI,
  LAUNCH_ABI,
  NATIVE_LAUNCH_FEE_CALLDATA,
  owedEthCalldata,
} from "./launch-verify";
import { REGISTRY } from "./registry";

/**
 * Read-only chain facts for Bodycount's launch and creator-fee screens, from the pinned Clanker v5
 * factory and fee escrow. Every read is pinned to one agreed block (chain-rpc.ts) after the code of
 * both contracts is checked against the registry, and the block is re-checked as canonical after.
 */
export type LaunchRead<T> =
  | { status: "read"; value: T; block: { number: string; timestamp: number } }
  | { status: "unverifiable"; reason: "registry_mismatch" | "rpc_unavailable" | "malformed" };

async function checkedCode(snap: ChainSnapshot): Promise<boolean> {
  const entries = [REGISTRY.factory, REGISTRY.feeEscrow];
  const codes = await Promise.all(entries.map((c) => snap.code(c.address as `0x${string}`)));
  return entries.every((c, i) => {
    const code = codes[i];
    return (
      code !== undefined && (code.length - 2) / 2 === c.codeBytes && keccak256(code) === c.codeHash
    );
  });
}

async function pinnedRead<T>(
  reader: ChainReader,
  run: (snap: ChainSnapshot) => Promise<T>,
): Promise<LaunchRead<T>> {
  try {
    const snap = await reader.snapshot();
    if (!(await checkedCode(snap))) return { status: "unverifiable", reason: "registry_mismatch" };
    const value = await run(snap);
    await snap.confirmCanonical();
    return {
      status: "read",
      value,
      block: { number: snap.block.number.toString(), timestamp: Number(snap.block.timestamp) },
    };
  } catch (error) {
    const kind = (error as { kind?: string } | null)?.kind;
    return {
      status: "unverifiable",
      reason: kind === "malformed" ? "malformed" : "rpc_unavailable",
    };
  }
}

/** The factory's current ETH launch fee, in wei. */
export function readNativeLaunchFee(reader: ChainReader): Promise<LaunchRead<bigint>> {
  return pinnedRead(reader, async (snap) => {
    const raw = await snap.call(
      REGISTRY.factory.address as `0x${string}`,
      NATIVE_LAUNCH_FEE_CALLDATA,
    );
    return decodeFunctionResult({ abi: LAUNCH_ABI, functionName: "nativeLaunchFee", data: raw });
  });
}

/**
 * ETH the escrow holds for `recipient` across every Clanker v5 token (one balance per recipient
 * and currency), in wei. This is what `claimFor(recipient, ETH)` would pay out right now.
 */
export function readClaimableEth(
  reader: ChainReader,
  recipient: `0x${string}`,
): Promise<LaunchRead<bigint>> {
  return pinnedRead(reader, async (snap) => {
    const raw = await snap.call(
      REGISTRY.feeEscrow.address as `0x${string}`,
      owedEthCalldata(recipient),
    );
    return decodeFunctionResult({ abi: ESCROW_ABI, functionName: "owed", data: raw });
  });
}

/**
 * A token's own name() and symbol(), for DISPLAY only on a new token's page before Clanker lists it.
 * Any contract can return any text here, so callers sanitise it and never use it to identify or
 * verify a token (that is the trade resolver's job, from the pinned registry). A call that reverts
 * or does not decode gives null for that field, not a failure.
 */
export function readTokenNames(
  reader: ChainReader,
  token: `0x${string}`,
): Promise<LaunchRead<{ name: string | null; symbol: string | null }>> {
  return pinnedRead(reader, async (snap) => {
    const one = async (functionName: "name" | "symbol") => {
      try {
        const raw = await snap.call(token, encodeFunctionData({ abi: erc20MetaAbi, functionName }));
        const value = decodeFunctionResult({ abi: erc20MetaAbi, functionName, data: raw });
        return typeof value === "string" ? value : null;
      } catch {
        return null;
      }
    };
    return { name: await one("name"), symbol: await one("symbol") };
  });
}
