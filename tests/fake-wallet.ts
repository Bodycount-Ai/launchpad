/**
 * A scriptable fake EIP-1193 wallet for tests. Lives outside `src/` so the guards never scan it.
 * It records every request so tests can assert exactly which wallet methods were called.
 */
export interface FakeCall {
  method: string;
  params?: unknown;
}

export interface FakeWalletOptions {
  accounts?: unknown;
  chainId?: unknown;
  /** Reject these methods with this error (e.g. `{ code: 4001 }`). */
  reject?: Record<string, unknown>;
  /** Never answer these methods (a prompt the user ignores). */
  hang?: string[];
  /** Answer a method yourself; return NO_ANSWER to fall through to the defaults. */
  respond?: (method: string, params: unknown) => unknown;
}

/** Returned by `respond` to mean "use the default answer". */
export const NO_ANSWER = Symbol("no answer");

export const ACCOUNT = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
export const OTHER_ACCOUNT = "0x1111111111111111111111111111111111111111";

export function createFakeWallet(options: FakeWalletOptions = {}) {
  const calls: FakeCall[] = [];
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const state = {
    accounts: "accounts" in options ? options.accounts : [ACCOUNT],
    chainId: "chainId" in options ? options.chainId : "0x2105",
    reject: { ...options.reject },
    hang: new Set(options.hang ?? []),
    respond: options.respond,
  };
  const hung: (() => void)[] = [];

  const provider = {
    async request(args: { method: string; params?: unknown }) {
      calls.push({ method: args.method, params: args.params });
      if (state.hang.has(args.method)) {
        await new Promise<void>((resolve) => hung.push(resolve));
      }
      if (args.method in state.reject) throw state.reject[args.method];
      const custom = state.respond?.(args.method, args.params);
      if (custom !== undefined && custom !== NO_ANSWER) return custom;
      switch (args.method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return state.accounts;
        case "eth_chainId":
          return state.chainId;
        case "wallet_switchEthereumChain":
          state.chainId = (args.params as { chainId: string }[])[0].chainId;
          return null;
        default:
          throw { code: 4200, message: "Unsupported" };
      }
    },
    on(event: string, listener: (...a: unknown[]) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
      return provider;
    },
    removeListener(event: string, listener: (...a: unknown[]) => void) {
      listeners.get(event)?.delete(listener);
      return provider;
    },
  };

  return {
    provider,
    calls,
    state,
    methods: () => calls.map((c) => c.method),
    emit: (event: string, ...args: unknown[]) =>
      [...(listeners.get(event) ?? [])].forEach((l) => l(...args)),
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
    totalListeners: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
    release: () => hung.splice(0).forEach((resolve) => resolve()),
  };
}

export type FakeWallet = ReturnType<typeof createFakeWallet>;

let counter = 0;
/** A valid UUIDv4 that differs per call. */
export const uuid = () => `350670db-19fa-4704-a166-${(++counter).toString(16).padStart(12, "0")}`;

/** Announce a provider the way a wallet extension does (EIP-6963). */
export function announce(
  win: Window,
  provider: unknown,
  info: Partial<{ uuid: unknown; name: unknown; rdns: unknown; icon: unknown }> = {},
) {
  const detail = Object.freeze({
    info: Object.freeze({
      uuid: uuid(),
      name: "Test Wallet",
      icon: "data:image/svg+xml,<svg/>",
      rdns: "com.example.test",
      ...info,
    }),
    provider,
  });
  win.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  return detail;
}

const word = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");

/**
 * A scriptable "chain" for balance reads: ETH balances per account, and ERC-20 tokens with
 * balances per owner and a decimals value. A token that is not listed answers `0x` (no contract),
 * like an address without code. Mutate it between calls to change what the wallet reports.
 */
export interface World {
  eth: Record<string, bigint>;
  tokens: Record<
    string,
    { balances: Record<string, bigint>; decimals?: bigint; balanceAnswer?: unknown; fail?: unknown }
  >;
}

export function worldResponder(world: World) {
  return (method: string, params: unknown): unknown => {
    const p = params as unknown[];
    if (method === "eth_getBalance") {
      const owner = String(p[0]).toLowerCase();
      return "0x" + (world.eth[owner] ?? BigInt(0)).toString(16);
    }
    if (method === "eth_call") {
      const { to, data } = p[0] as { to: string; data: string };
      const token = world.tokens[to.toLowerCase()];
      if (!token) return "0x";
      if (token.fail) throw token.fail;
      if (data.startsWith("0x70a08231")) {
        if (token.balanceAnswer !== undefined) return token.balanceAnswer;
        const owner = "0x" + data.slice(-40);
        return word(token.balances[owner] ?? BigInt(0));
      }
      if (data === "0x313ce567") return word(token.decimals ?? BigInt(18));
    }
    return NO_ANSWER;
  };
}
