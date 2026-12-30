import "server-only";
import type { Signature } from "@solana/kit";
import type { Outcome, Refusal } from "./actions";
import { solanaFullRpc } from "./env";
import type { Lifetime } from "./tx";

/** HTTP status for each refusal the Solana actions can give. */
const STATUS: Record<Refusal, number> = {
  solana_off: 404,
  not_set_up: 409,
  already_set_up: 409,
  not_owner: 403,
  storage_off: 503,
  invalid_request: 400,
  not_found: 404,
  nothing_to_claim: 409,
  unavailable: 503,
};

export const NO_STORE = { "Cache-Control": "no-store" } as const;

export function outcomeResponse<T>(r: Outcome<T>): Response {
  if (r.ok) return Response.json({ data: r.value }, { headers: NO_STORE });
  return Response.json(
    { error: r.refusal, ...(r.detail ? { detail: r.detail } : {}) },
    { status: STATUS[r.refusal], headers: NO_STORE },
  );
}

/** A recent blockhash from the configured RPC, for a transaction the wallet signs next. */
export async function latestLifetime(): Promise<Lifetime> {
  const { value } = await solanaFullRpc().getLatestBlockhash({ commitment: "confirmed" }).send();
  return value;
}

export type SolanaTxStatus = { status: "pending" | "confirmed" | "failed" };

/** Where one sent transaction stands. Read only; nothing is ever resent. */
export async function solanaTxStatus(signature: Signature): Promise<SolanaTxStatus> {
  const { value } = await solanaFullRpc()
    .getSignatureStatuses([signature], { searchTransactionHistory: true })
    .send();
  const s = value[0];
  if (!s) return { status: "pending" };
  if (s.err) return { status: "failed" };
  return {
    status:
      s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized"
        ? "confirmed"
        : "pending",
  };
}

/** Turns a thrown RPC or build error into a short, secret-free refusal. */
export function unavailable(): Response {
  return Response.json(
    { error: "unavailable", retryAfter: 5 },
    { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } },
  );
}
