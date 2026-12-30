import "server-only";

import {
  claimForEthCalldata,
  CREATE_LAUNCH_SELECTOR,
  launchedTokenFromLogs,
} from "./launch-verify";
import { REGISTRY } from "./registry";
import type { TxObservation } from "./tx-answer";

/** Where a sent launch or fee claim stands, from what every endpoint agreed on. */
export type LaunchTxStatus =
  | { status: "unknown" }
  | { status: "pending" }
  | { status: "reverted"; block: string }
  | { status: "not_ours" }
  | { status: "launched"; block: string; token: `0x${string}` | null }
  | { status: "claimed"; block: string }
  | { status: "unverifiable"; reason: string };

const lower = (a: string) => a.toLowerCase();

export function launchStateFor(
  kind: "launch" | "claim",
  obs: TxObservation,
  account: `0x${string}`,
): LaunchTxStatus {
  const tx = obs.tx;
  if (!tx) return { status: "unknown" };
  if (lower(tx.from) !== lower(account)) return { status: "not_ours" };
  if (kind === "launch") {
    if (!tx.to || lower(tx.to) !== lower(REGISTRY.factory.address)) return { status: "not_ours" };
    if (!tx.input.startsWith(CREATE_LAUNCH_SELECTOR)) return { status: "not_ours" };
  } else {
    if (!tx.to || lower(tx.to) !== lower(REGISTRY.feeEscrow.address)) return { status: "not_ours" };
    if (tx.input !== lower(claimForEthCalldata(account))) return { status: "not_ours" };
    if (tx.value !== "0") return { status: "not_ours" };
  }
  if (!obs.receipt || !obs.canonical) return { status: "pending" };
  const block = obs.receipt.blockNumber;
  if (!obs.receipt.succeeded) return { status: "reverted", block };
  if (kind === "claim") return { status: "claimed", block };
  return { status: "launched", block, token: launchedTokenFromLogs(obs.receipt.logs, account) };
}
