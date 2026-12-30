import {
  checkSolanaTransaction,
  connectSolanaWallet,
  disconnectSolanaWallet,
  signAndSendWithWallet,
  SolanaSendError,
  watchSolanaWallets,
  type StandardAccount,
  type StandardWallet,
} from "./standard";

/** The page's one Solana wallet state, shared by every component that shows or uses it. */
export type SolanaSnapshot = {
  wallets: readonly StandardWallet[];
  wallet: StandardWallet | null;
  account: StandardAccount | null;
  phase: "idle" | "connecting" | "connected" | "error";
};

const SERVER: SolanaSnapshot = { wallets: [], wallet: null, account: null, phase: "idle" };

export function createSolanaWalletStore() {
  let snap: SolanaSnapshot = SERVER;
  const listeners = new Set<() => void>();
  let stop: (() => void) | null = null;
  const set = (next: Partial<SolanaSnapshot>) => {
    snap = { ...snap, ...next };
    for (const l of listeners) l();
  };
  return {
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot: () => snap,
    getServerSnapshot: () => SERVER,
    start() {
      stop ??= watchSolanaWallets((wallets) => set({ wallets }));
    },
    async connect(w: StandardWallet) {
      set({ phase: "connecting" });
      try {
        const account = await connectSolanaWallet(w);
        set(account ? { wallet: w, account, phase: "connected" } : { phase: "error" });
      } catch {
        set({ phase: "error" });
      }
    },
    async disconnect() {
      const w = snap.wallet;
      set({ wallet: null, account: null, phase: "idle" });
      if (w) await disconnectSolanaWallet(w).catch(() => {});
    },
    /**
     * Checks a transaction from Bodycount's server, then has the connected wallet sign and send it.
     * Returns the signature. Throws SolanaSendError("rejected") when the person declines.
     */
    async signAndSend(base64: string): Promise<string> {
      const { wallet, account } = snap;
      if (!wallet || !account) throw new SolanaSendError("failed");
      const check = checkSolanaTransaction(base64, account.address);
      if (!check.ok) throw new SolanaSendError("failed");
      return signAndSendWithWallet(wallet, account, check.bytes);
    },
  };
}

export type SolanaWalletStore = ReturnType<typeof createSolanaWalletStore>;
