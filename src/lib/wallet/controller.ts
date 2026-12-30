import {
  createDiscovery,
  legacyWallet,
  type DiscoveredWallet,
  type Discovery,
  type WalletOption,
  type WalletWindow,
} from "./discovery";
import {
  BuyRefusedError,
  WalletDataError,
  getAccounts,
  getChainId,
  getEthBalance,
  isBaseChain,
  parseAccounts,
  parseChainId,
  readTokenBalance,
  readTokenDecimals,
  requestAccounts,
  sendPermit2Approval,
  sendPermit2Revoke,
  sendTokenApproval,
  sendTokenRevoke,
  sendFeeClaim,
  sendVerifiedBuy,
  sendVerifiedLaunch,
  sendVerifiedSell,
  switchToBase,
  walletErrorKind,
} from "./rpc";
import { BASE_CHAIN_ID } from "@/lib/site";

/**
 * Why the last attempt did not go as asked. Fixed kinds only: wallet-supplied error text is never
 * shown (it is untrusted), see NOTICE_TEXT.
 */
export type WalletNoticeKind =
  | "rejected"
  | "pending"
  | "no-account"
  | "bad-data"
  | "failed"
  | "locked"
  | "provider-disconnected"
  | "switch-rejected"
  | "switch-failed";

export const NOTICE_TEXT: Record<WalletNoticeKind, string> = {
  rejected: "The request was declined in your wallet. Nothing was connected.",
  pending: "Your wallet already has a request open. Check the wallet window, then try again.",
  "no-account": "Your wallet did not share an account. Nothing was connected.",
  "bad-data": "The wallet sent an answer Bodycount could not read, so it was disconnected.",
  failed: "Could not reach the wallet. Check that it is unlocked, then try again.",
  locked: "Your wallet no longer shares an account with this site (locked or access removed).",
  "provider-disconnected": "Your wallet reports it is disconnected from the network.",
  "switch-rejected": "Switching network was declined in your wallet.",
  "switch-failed":
    "The wallet could not switch to Base. Add or choose the Base network in your wallet, then try again.",
};

export type Network = "base" | "other" | "unknown";

export interface WalletSnapshot {
  /** Wallets that can be offered (EIP-6963 announcements, or the legacy fail-over). */
  wallets: readonly WalletOption[];
  phase: "disconnected" | "connecting" | "connected";
  /** The wallet being used (connecting or connected). */
  wallet: WalletOption | null;
  /** The connected account, lower-case. An unauthenticated claim by the wallet. */
  account: `0x${string}` | null;
  /** Decimal chain id as reported, or null when not known. */
  chainId: string | null;
  network: Network;
  switching: boolean;
  notice: WalletNoticeKind | null;
}

const INITIAL: WalletSnapshot = {
  wallets: [],
  phase: "disconnected",
  wallet: null,
  account: null,
  chainId: null,
  network: "unknown",
  switching: false,
  notice: null,
};

/** Thrown by a read session when the account, network or connection changed under it. */
export class StaleReadError extends Error {
  constructor() {
    super("wallet state changed during a read");
  }
}

/**
 * A handle for reading the connected account's balances. It exists only while connected on Base
 * and is valid only for the account and chain it was opened for: any account change, chain
 * change or disconnect makes `isCurrent()` false and every method then throws StaleReadError
 * before touching the provider. The provider itself is never handed out.
 */
export interface ReadSession {
  readonly account: `0x${string}`;
  isCurrent(): boolean;
  ethBalance(): Promise<bigint>;
  tokenBalance(token: string): Promise<bigint>;
  tokenDecimals(token: string): Promise<number>;
  /** Re-read the wallet's chain id: true only if it is still Base. */
  stillOnBase(): Promise<boolean>;
}

/**
 * Why a buy (Phase 4.5b PR A), a sell or one of its approvals (PR C) did not reach the chain, or
 * might not have:
 * - `aborted`: refused before the wallet was asked (the account, chain or connection changed, or
 *   the transaction failed a check). Nothing was sent.
 * - `rejected`: the person declined it in the wallet (code 4001). Nothing was sent.
 * - `unknown`: the wallet was asked and did not hand back a transaction hash. It MAY have been sent.
 *   Never retried or resent automatically.
 */
export class BuySendError extends Error {
  constructor(readonly kind: "aborted" | "rejected" | "unknown") {
    super(`transaction not confirmed as sent: ${kind}`);
    this.name = "BuySendError";
  }
}

/**
 * A handle for sending ONE verified buy from the connected account on the local fork (Phase 4.5b
 * PR A), or on Base mainnet when the server enables mainnet trading. It exists only while connected
 * on the expected chain (8453 only for a mainnet session, never for a fork one), and is valid only for the
 * account and chain it was opened for. `send` re-reads the wallet's chain id and account right
 * before asking the wallet, and refuses if either changed. The provider is never handed out.
 */
export interface BuySession {
  readonly account: `0x${string}`;
  readonly chainId: bigint;
  /** "base" for a Base mainnet session (8453), "fork" for the local fork. */
  readonly network: "fork" | "base";
  isCurrent(): boolean;
  /** Resolves to the transaction hash, or throws BuySendError. Never retries. */
  send(tx: { to: string; value: bigint; data: string }): Promise<`0x${string}`>;
}

/**
 * A handle for ONE send of the sell flow from the connected account on the local fork (Phase 4.5b
 * PR C): either one exact approval, the sell itself, or (PR #33 follow-up) one revocation. Like `BuySession`, it is valid only for the
 * account and chain it was opened for, re-reads both right before asking the wallet, and allows a
 * single send: the next step needs a fresh prepare and a fresh session. Errors are `BuySendError`.
 */
export interface SellSession {
  readonly account: `0x${string}`;
  readonly chainId: bigint;
  readonly network: "fork" | "base";
  isCurrent(): boolean;
  /** The token's ERC-20 approve of the pinned Permit2, for exactly `amount`. */
  approveToken(a: { token: string; amount: bigint }): Promise<`0x${string}`>;
  /** Permit2's on-chain approve of the pinned router for `token`, exactly `amount`. */
  approvePermit2(a: { token: string; amount: bigint; expiration: number }): Promise<`0x${string}`>;
  /** The verified sell (no ETH attached). */
  sell(tx: { to: string; token: string; data: string }): Promise<`0x${string}`>;
  /** The token's ERC-20 approve of the pinned Permit2 for exactly zero (PR #33 follow-up, M-2). */
  revokeToken(a: { token: string }): Promise<`0x${string}`>;
  /** Permit2's approve of the pinned router for `token`, amount 0 and expiration 0 (M-2). */
  revokePermit2(a: { token: string }): Promise<`0x${string}`>;
}

/**
 * Bodycount: a handle for ONE launch or ONE creator-fee claim from the connected account, on the
 * local fork or on Base mainnet when the server enables sends. Same rules as `BuySession`: valid
 * only for its account and chain, both re-read right before the wallet is asked, one send, no retry.
 */
export interface LaunchSession {
  readonly account: `0x${string}`;
  readonly chainId: bigint;
  readonly network: "fork" | "base";
  isCurrent(): boolean;
  launch(tx: {
    to: string;
    value: bigint;
    data: string;
    buyTaxPercent: number;
    sellTaxPercent: number;
  }): Promise<`0x${string}`>;
  /** `claimFor(account, ETH)` on the pinned Clanker v5 fee escrow. */
  claimFees(): Promise<`0x${string}`>;
}

export interface WalletController {
  /**
   * A launch or claim session: on the local fork (`network` "fork", never 8453) or on Base mainnet
   * (`network` "base", 8453 only), as the server said. Null unless connected on that chain.
   */
  beginLaunch(network: "fork" | "base", expectedChainId: bigint): LaunchSession | null;
  /** A read session for the connected account, or null unless connected on Base. */
  beginRead(): ReadSession | null;
  /**
   * A sell-flow session for the connected account on `expectedChainId` (the local fork's id), or
   * null. Base mainnet (8453) is refused here, as for buys: use `beginMainnetSell`.
   */
  beginSell(expectedChainId: bigint): SellSession | null;
  /**
   * A buy session for the connected account on `expectedChainId` (the local fork's id), or null.
   * Base mainnet (8453) is refused here: use `beginMainnetBuy`.
   */
  beginBuy(expectedChainId: bigint): BuySession | null;
  /**
   * A buy session on Base mainnet (8453) for the connected account, or null unless the wallet is
   * connected on Base. Called by the buy panel only when the server has mainnet trading enabled.
   * Same rules as a fork session: one send, chain and account re-read right before the wallet is
   * asked, no retry. Its sends say `network: "base"` to the RPC module, which refuses 8453 otherwise.
   */
  beginMainnetBuy(): BuySession | null;
  /** The sell-flow session on Base mainnet (8453); see `beginMainnetBuy`. */
  beginMainnetSell(): SellSession | null;
  /** Begin discovery (idempotent). The page-lifetime listener is never removed. */
  start(): void;
  /** Ask wallets to announce again and re-check the legacy fail-over (call when the UI opens). */
  refresh(): void;
  connect(walletId: string): Promise<void>;
  /** Forget the wallet in this app. EIP-1193 has no disconnect: permission stays in the wallet. */
  disconnect(): void;
  switchToBase(): Promise<void>;
  subscribe(callback: () => void): () => void;
  getSnapshot(): WalletSnapshot;
  getServerSnapshot(): WalletSnapshot;
  /** Tests only. */
  dispose(): void;
}

/**
 * The wallet connection state machine. All wallet data is validated before it is used; events
 * from a wallet other than the active one, or from an attempt that has since been cancelled or
 * replaced, are ignored (every attempt takes a generation number). Nothing is stored anywhere:
 * state is memory only, so a reload starts disconnected and the user connects again (a wallet
 * that already approved this site answers without a prompt).
 */
export function createWalletController(win: WalletWindow | undefined): WalletController {
  let snapshot = INITIAL;
  const subscribers = new Set<() => void>();
  let discovery: Discovery | null = null;
  let stopDiscoverySubscription: (() => void) | null = null;
  let generation = 0;
  /** Bumped by every chainChanged event: a chain read started before one is stale (see readChain). */
  let chainVersion = 0;
  let active: {
    wallet: DiscoveredWallet;
    detach: () => void;
  } | null = null;

  function set(patch: Partial<WalletSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const cb of [...subscribers]) cb();
  }

  const walletList = (): DiscoveredWallet[] => {
    if (!win || !discovery) return [];
    const found = [...discovery.list()];
    if (found.length > 0) return found;
    const legacy = legacyWallet(win);
    return legacy ? [legacy] : [];
  };

  function syncWallets() {
    const list = walletList();
    const same =
      list.length === snapshot.wallets.length &&
      list.every(
        (w, i) => w.id === snapshot.wallets[i]?.id && w.name === snapshot.wallets[i]?.name,
      );
    if (!same) set({ wallets: list.map(({ id, name, rdns }) => ({ id, name, rdns })) });
  }

  function setChain(chainId: bigint | null) {
    set({
      chainId: chainId === null ? null : chainId.toString(10),
      network: chainId === null ? "unknown" : isBaseChain(chainId) ? "base" : "other",
    });
  }

  /**
   * Read the wallet's chain and apply it, unless the attempt was replaced or a chainChanged event
   * arrived after the read was sent (that event is newer than the answer, which may describe the
   * chain from before it).
   */
  async function readChain(wallet: DiscoveredWallet, gen: number) {
    const version = chainVersion;
    const chain = await getChainId(wallet.provider).catch(() => null);
    if (gen === generation && version === chainVersion) setChain(chain);
  }

  function reset(notice: WalletNoticeKind | null) {
    generation++;
    // detach() never throws (it guards each removal: the provider is untrusted), so the state
    // below always clears.
    active?.detach();
    active = null;
    set({
      phase: "disconnected",
      wallet: null,
      account: null,
      chainId: null,
      network: "unknown",
      switching: false,
      notice,
    });
  }

  function attach(wallet: DiscoveredWallet, gen: number) {
    const { provider } = wallet;
    const current = () => gen === generation && active?.wallet === wallet;
    const onAccounts = (value: unknown) => {
      if (!current()) return;
      const accounts = parseAccounts(value);
      if (!accounts) return reset("bad-data");
      if (accounts.length === 0) return reset("locked");
      set({ account: accounts[0] });
    };
    const onChain = (value: unknown) => {
      if (!current()) return;
      chainVersion++;
      setChain(parseChainId(value));
    };
    const onDisconnect = () => {
      if (current()) reset("provider-disconnected");
    };
    provider.on("accountsChanged", onAccounts);
    provider.on("chainChanged", onChain);
    provider.on("disconnect", onDisconnect);
    active = {
      wallet,
      detach: () => {
        // Each removal on its own, so one that throws does not skip the others.
        for (const [event, listener] of [
          ["accountsChanged", onAccounts],
          ["chainChanged", onChain],
          ["disconnect", onDisconnect],
        ] as const) {
          try {
            provider.removeListener(event, listener);
          } catch {
            // Untrusted provider; the listener is inert anyway.
          }
        }
      },
    };
  }

  /**
   * The shared core of a send session (buy, PR A; sell flow, PR C): only while connected on the
   * expected chain, which is Base mainnet (8453) for a mainnet session and never for a fork one; valid for that account, chain and connection only;
   * ONE send; the chain id and account are read again immediately before the wallet is asked.
   * `aborted` and `rejected` mean nothing was sent; `unknown` means it MAY have been. No retry.
   */
  function openSendSession(network: "fork" | "base", expectedChainId: bigint) {
    if (
      expectedChainId <= BigInt(0) ||
      // Base mainnet if and only if the session is a mainnet one.
      isBaseChain(expectedChainId) !== (network === "base") ||
      snapshot.phase !== "connected" ||
      snapshot.chainId !== expectedChainId.toString(10) ||
      !snapshot.account ||
      !active
    ) {
      return null;
    }
    const { wallet } = active;
    const { account } = snapshot;
    const gen = generation;
    const version = chainVersion;
    const chainText = expectedChainId.toString(10);
    const isCurrent = () =>
      gen === generation &&
      version === chainVersion &&
      active?.wallet === wallet &&
      snapshot.phase === "connected" &&
      snapshot.account === account &&
      snapshot.chainId === chainText;
    let used = false;
    async function run(
      ask: (provider: typeof wallet.provider) => Promise<`0x${string}`>,
    ): Promise<`0x${string}`> {
      // One send per session: a second press needs a fresh prepare and a fresh session.
      if (used || !isCurrent()) throw new BuySendError("aborted");
      used = true;
      // Immediately before asking the wallet: the chain and the account, read again.
      let chain: bigint | null;
      let accounts: `0x${string}`[];
      try {
        chain = await getChainId(wallet.provider);
        accounts = await getAccounts(wallet.provider);
      } catch {
        throw new BuySendError("aborted");
      }
      if (chain !== expectedChainId || accounts[0] !== account || !isCurrent()) {
        throw new BuySendError("aborted");
      }
      try {
        return await ask(wallet.provider);
      } catch (error) {
        if (error instanceof BuyRefusedError) throw new BuySendError("aborted");
        if (walletErrorKind(error) === "rejected") throw new BuySendError("rejected");
        throw new BuySendError("unknown");
      }
    }
    return { account, isCurrent, run };
  }

  function buySession(network: "fork" | "base", expectedChainId: bigint): BuySession | null {
    const session = openSendSession(network, expectedChainId);
    if (!session) return null;
    const { account, run } = session;
    return {
      account,
      chainId: expectedChainId,
      network,
      isCurrent: session.isCurrent,
      send: (tx) =>
        run((provider) =>
          sendVerifiedBuy(provider, {
            from: account,
            to: tx.to,
            value: tx.value,
            data: tx.data,
            chainId: expectedChainId,
            network,
          }),
        ),
    };
  }

  function sellSession(network: "fork" | "base", expectedChainId: bigint): SellSession | null {
    const session = openSendSession(network, expectedChainId);
    if (!session) return null;
    const { account, run } = session;
    return {
      account,
      chainId: expectedChainId,
      network,
      isCurrent: session.isCurrent,
      approveToken: (a) =>
        run((provider) =>
          sendTokenApproval(provider, {
            from: account,
            token: a.token,
            amount: a.amount,
            chainId: expectedChainId,
            network,
          }),
        ),
      approvePermit2: (a) =>
        run((provider) =>
          sendPermit2Approval(provider, {
            from: account,
            token: a.token,
            amount: a.amount,
            expiration: a.expiration,
            chainId: expectedChainId,
            network,
            nowSeconds: Math.floor(Date.now() / 1000),
          }),
        ),
      sell: (tx) =>
        run((provider) =>
          sendVerifiedSell(provider, {
            from: account,
            to: tx.to,
            token: tx.token,
            data: tx.data,
            chainId: expectedChainId,
            network,
          }),
        ),
      revokeToken: (a) =>
        run((provider) =>
          sendTokenRevoke(provider, {
            from: account,
            token: a.token,
            chainId: expectedChainId,
            network,
          }),
        ),
      revokePermit2: (a) =>
        run((provider) =>
          sendPermit2Revoke(provider, {
            from: account,
            token: a.token,
            chainId: expectedChainId,
            network,
          }),
        ),
    };
  }

  function launchSession(network: "fork" | "base", expectedChainId: bigint): LaunchSession | null {
    if (network === "base" && expectedChainId !== BigInt(BASE_CHAIN_ID)) return null;
    if (network === "fork" && expectedChainId === BigInt(BASE_CHAIN_ID)) return null;
    const session = openSendSession(network, expectedChainId);
    if (!session) return null;
    const { account, run } = session;
    return {
      account,
      chainId: expectedChainId,
      network,
      isCurrent: session.isCurrent,
      launch: (tx) =>
        run((provider) =>
          sendVerifiedLaunch(provider, {
            from: account,
            to: tx.to,
            value: tx.value,
            data: tx.data,
            buyTaxPercent: tx.buyTaxPercent,
            sellTaxPercent: tx.sellTaxPercent,
            chainId: expectedChainId,
            network,
          }),
        ),
      claimFees: () =>
        run((provider) =>
          sendFeeClaim(provider, { from: account, chainId: expectedChainId, network }),
        ),
    };
  }

  return {
    beginLaunch(network, expectedChainId) {
      return launchSession(network, expectedChainId);
    },
    beginRead() {
      if (
        snapshot.phase !== "connected" ||
        snapshot.network !== "base" ||
        !snapshot.account ||
        !active
      ) {
        return null;
      }
      const { wallet } = active;
      const { account } = snapshot;
      const gen = generation;
      const version = chainVersion;
      const isCurrent = () =>
        gen === generation &&
        version === chainVersion &&
        active?.wallet === wallet &&
        snapshot.phase === "connected" &&
        snapshot.account === account &&
        snapshot.network === "base";
      const guarded =
        <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
          if (!isCurrent()) throw new StaleReadError();
          return fn(...args);
        };
      return {
        account,
        isCurrent,
        ethBalance: guarded(() => getEthBalance(wallet.provider, account)),
        tokenBalance: guarded((token: string) => readTokenBalance(wallet.provider, token, account)),
        tokenDecimals: guarded((token: string) => readTokenDecimals(wallet.provider, token)),
        stillOnBase: guarded(async () => isBaseChain(await getChainId(wallet.provider))),
      };
    },

    beginBuy(expectedChainId) {
      return buySession("fork", expectedChainId);
    },
    beginMainnetBuy() {
      return buySession("base", BigInt(BASE_CHAIN_ID));
    },
    beginSell(expectedChainId) {
      return sellSession("fork", expectedChainId);
    },
    beginMainnetSell() {
      return sellSession("base", BigInt(BASE_CHAIN_ID));
    },

    start() {
      if (!win || discovery) return;
      discovery = createDiscovery(win);
      stopDiscoverySubscription = discovery.subscribe(syncWallets);
      syncWallets();
    },
    refresh() {
      if (!discovery) return;
      discovery.requestAnnouncements();
      syncWallets();
    },

    async connect(walletId) {
      if (snapshot.phase === "connecting") return;
      const wallet = walletList().find((w) => w.id === walletId);
      if (!wallet) return;
      if (snapshot.phase === "connected") reset(null);
      const gen = ++generation;
      set({ phase: "connecting", wallet: toOption(wallet), notice: null });
      try {
        const accounts = await requestAccounts(wallet.provider);
        if (gen !== generation) return;
        if (accounts.length === 0) return reset("no-account");
        attach(wallet, gen);
        set({ phase: "connected", account: accounts[0] });
        await readChain(wallet, gen);
      } catch (error) {
        if (gen !== generation) return;
        reset(connectNotice(error));
      }
    },

    disconnect() {
      reset(null);
    },

    async switchToBase() {
      if (snapshot.phase !== "connected" || snapshot.switching || !active) return;
      const { wallet } = active;
      const gen = generation;
      set({ switching: true, notice: null });
      try {
        await switchToBase(wallet.provider);
        if (gen !== generation) return;
        await readChain(wallet, gen);
        if (gen === generation) set({ switching: false });
      } catch (error) {
        if (gen !== generation) return;
        set({
          switching: false,
          notice: walletErrorKind(error) === "rejected" ? "switch-rejected" : "switch-failed",
        });
      }
    },

    subscribe(callback) {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => INITIAL,
    dispose() {
      generation++;
      active?.detach();
      active = null;
      stopDiscoverySubscription?.();
      discovery?.dispose();
      discovery = null;
      subscribers.clear();
      snapshot = INITIAL;
    },
  };
}

function toOption({ id, name, rdns }: DiscoveredWallet): WalletOption {
  return { id, name, rdns };
}

function connectNotice(error: unknown): WalletNoticeKind {
  if (error instanceof WalletDataError) return "bad-data";
  const kind = walletErrorKind(error);
  return kind === "rejected" ? "rejected" : kind === "pending" ? "pending" : "failed";
}
