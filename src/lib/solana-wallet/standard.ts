import {
  getBase58Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { isSolanaAddress } from "@/lib/solana";

/**
 * Solana wallets in the browser through the Wallet Standard (Phantom, Solflare, Backpack and others
 * announce themselves this way). No wallet library: the handshake below is the standard's own two
 * window events. The only things ever asked of a wallet are to connect, and to sign and send a
 * transaction this site built, after checkSolanaTransaction has looked it over.
 */

export const SOLANA_MAINNET = "solana:mainnet";

export type StandardAccount = { address: string; chains: readonly string[] };

type ConnectFeature = {
  connect(input?: { silent?: boolean }): Promise<{ accounts: readonly StandardAccount[] }>;
};
type DisconnectFeature = { disconnect(): Promise<void> };
type SignAndSendFeature = {
  signAndSendTransaction(
    ...inputs: { account: StandardAccount; transaction: Uint8Array; chain: string }[]
  ): Promise<readonly { signature: Uint8Array }[]>;
};

export type StandardWallet = {
  name: string;
  icon: string;
  chains: readonly string[];
  accounts: readonly StandardAccount[];
  features: Record<string, unknown>;
};

/** A wallet Bodycount can use: on Solana mainnet, can connect and can sign and send. */
export function usableSolanaWallet(w: StandardWallet): boolean {
  return (
    Array.isArray(w.chains) &&
    w.chains.includes(SOLANA_MAINNET) &&
    typeof (w.features["standard:connect"] as ConnectFeature | undefined)?.connect === "function" &&
    typeof (w.features["solana:signAndSendTransaction"] as SignAndSendFeature | undefined)
      ?.signAndSendTransaction === "function"
  );
}

/** Starts listening for wallets; calls `onChange` with every usable wallet seen so far. */
export function watchSolanaWallets(onChange: (wallets: StandardWallet[]) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const seen = new Set<StandardWallet>();
  const emit = () => onChange([...seen].filter(usableSolanaWallet));
  const api = {
    register(...wallets: StandardWallet[]) {
      for (const w of wallets) seen.add(w);
      emit();
      return () => {
        for (const w of wallets) seen.delete(w);
        emit();
      };
    },
  };
  const onRegister = (event: Event) => {
    const callback = (event as CustomEvent).detail;
    if (typeof callback === "function") {
      try {
        callback(api);
      } catch {
        // a wallet's own error; ignore it
      }
    }
  };
  window.addEventListener("wallet-standard:register-wallet", onRegister);
  try {
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  } catch {
    // no CustomEvent support
  }
  return () => window.removeEventListener("wallet-standard:register-wallet", onRegister);
}

export async function connectSolanaWallet(w: StandardWallet): Promise<StandardAccount | null> {
  const { accounts } = await (w.features["standard:connect"] as ConnectFeature).connect();
  const account =
    accounts.find((a) => a.chains?.includes(SOLANA_MAINNET) && isSolanaAddress(a.address)) ??
    accounts.find((a) => isSolanaAddress(a.address));
  return account ?? null;
}

export async function disconnectSolanaWallet(w: StandardWallet): Promise<void> {
  const f = w.features["standard:disconnect"] as DisconnectFeature | undefined;
  if (f) await f.disconnect();
}

/** Programs a Bodycount transaction may call: compute budget, Meteora's curve and the token basics. */
export const ALLOWED_PROGRAMS = new Set([
  "ComputeBudget111111111111111111111111111111",
  "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN",
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s",
]);

export type TxCheck = { ok: true; bytes: Uint8Array } | { ok: false; problem: string };

/**
 * Looks over a transaction from Bodycount's own server before the wallet sees it: the connected
 * account pays for it, and it calls only the programs above. The wallet still shows its own
 * preview, and the person still decides.
 */
export function checkSolanaTransaction(base64: unknown, account: string): TxCheck {
  if (typeof base64 !== "string" || base64.length > 4000) return { ok: false, problem: "shape" };
  let bytes: Uint8Array;
  try {
    bytes = getBase64Encoder().encode(base64) as Uint8Array;
    const tx = getTransactionDecoder().decode(bytes);
    const decoded = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    // Bodycount builds version 0 transactions only.
    if (decoded.version !== 0) return { ok: false, problem: "version" };
    const msg = decoded;
    const keys = msg.staticAccounts;
    if (keys[0] !== account) return { ok: false, problem: "payer" };
    if ("addressTableLookups" in msg && (msg.addressTableLookups?.length ?? 0) > 0)
      return { ok: false, problem: "lookups" };
    for (const ix of msg.instructions) {
      const program = keys[ix.programAddressIndex];
      if (!program || !ALLOWED_PROGRAMS.has(program)) return { ok: false, problem: "program" };
    }
  } catch {
    return { ok: false, problem: "decode" };
  }
  return { ok: true, bytes };
}

export class SolanaSendError extends Error {
  constructor(readonly kind: "rejected" | "failed") {
    super(kind);
  }
}

/** Has the wallet sign and send; returns the signature (base58). Never retried. */
export async function signAndSendWithWallet(
  w: StandardWallet,
  account: StandardAccount,
  bytes: Uint8Array,
): Promise<string> {
  const f = w.features["solana:signAndSendTransaction"] as SignAndSendFeature;
  let out: readonly { signature: Uint8Array }[];
  try {
    out = await f.signAndSendTransaction({ account, transaction: bytes, chain: SOLANA_MAINNET });
  } catch (e) {
    const msg = e instanceof Error ? e.message.toLowerCase() : "";
    throw new SolanaSendError(/reject|denied|cancel|declin/.test(msg) ? "rejected" : "failed");
  }
  const sig = out[0]?.signature;
  if (!(sig instanceof Uint8Array) || sig.length !== 64) throw new SolanaSendError("failed");
  return getBase58Decoder().decode(sig);
}
