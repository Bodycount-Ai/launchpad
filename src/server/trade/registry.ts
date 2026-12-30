import "server-only";

/**
 * The pinned set of contracts the trade code may ever rely on, with the runtime-code hash each
 * must still have. Everything here was verified in the Phase 4.0 spikes at Base block 70,808,004
 * (hash 0x7e07107a...e56f97, 2026-12-15) from two independent RPC endpoints, and against
 * Sourcify full or exact matches. Reproduction steps: docs/TRADE-REGISTRY.md.
 *
 * `codeHash` is keccak256 of the deployed runtime code. The resolver re-checks every entry against
 * the chain before it trusts a token: if an address no longer has exactly this code (destroyed,
 * replaced, or never the contract we verified), every answer becomes `unverifiable` rather than
 * silently trusting a changed contract. The check proves the code is the code we reviewed; it does
 * not prove that code is safe (see docs/SECURITY.md).
 *
 * An address that is not in this file is never a trade target. Clanker API data, wallet data and
 * user input are never used to add to it.
 */
export const TRADE_CHAIN_ID = 8453 as const;

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

/** Pool tick spacing of Clanker v5 pools, and the static LP fee of their PoolKey. */
export const V5_TICK_SPACING = 200;
export const V5_POOL_FEE = 0;
/** The hook's config rate scale: 1e8 = 100%. Read from the chain and compared; see resolve.ts. */
export const V5_CONFIG_RATE_SCALE = 100_000_000;
/** The hook's internal scale (`RATE_SCALE()`): 1e24 = 100%. Read from the chain and compared. */
export const V5_HOOK_RATE_SCALE = BigInt("1000000000000000000000000");

export interface RegistryContract {
  readonly name: string;
  readonly address: `0x${string}`;
  readonly codeHash: `0x${string}`;
  readonly codeBytes: number;
  /**
   * What the app uses it for. `later` entries are pinned and hourly code-checked but never called
   * yet (Permit2). `read` entries are called by the registry or the quote
   * engine, and re-checked on every quote.
   */
  readonly use: "read" | "later";
}

export const REGISTRY = {
  factory: {
    name: "Clanker v5 launch factory (TaxRWAERC20LaunchpadFactory)",
    address: "0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0",
    codeHash: "0x49b3aa458cd280a60d70e70f3f17eaceb445b28a474882a4f562e97943de6f9d",
    codeBytes: 23776,
    use: "read",
  },
  hook: {
    name: "Clanker v5 hook (TaxLaunchHook)",
    address: "0x5E320eA6278107968C119942E57d876c5F922AcC",
    codeHash: "0x63a7a9305131db2170e13188af488aa033fb658383a8e470de34c58f6438cf6b",
    codeBytes: 23685,
    use: "read",
  },
  feeEscrow: {
    name: "Clanker v5 fee escrow",
    address: "0x5dd237d1f716C65426CCd2FAe82B95109825FA61",
    codeHash: "0xb8dbf2edad5c08ad9a9c44866075862d1faf62be41b614301cf8aeae60c295eb",
    codeBytes: 1873,
    use: "read",
  },
  poolManager: {
    name: "Uniswap v4 PoolManager",
    address: "0x498581fF718922c3f8e6A244956aF099B2652b2b",
    codeHash: "0x83b2af6e9f3158defc2811cbcb0db71ecf8b2ba2abea39c39e370ac5c6f43eb6",
    codeBytes: 24009,
    use: "read",
  },
  stateView: {
    name: "Uniswap v4 StateView",
    address: "0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71",
    codeHash: "0xbbd5859677ef5491143133e8ed2b8faa0272f6fc2cbae94c53e79cc8c0538545",
    codeBytes: 3531,
    use: "read",
  },
  multicall3: {
    name: "Multicall3",
    address: "0xcA11bde05977b3631167028862bE2a173976CA11",
    codeHash: "0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891",
    codeBytes: 3808,
    use: "read",
  },
  quoter: {
    name: "Uniswap v4 Quoter",
    address: "0x0d5e0F971ED27FBfF6c2837bf31316121532048D",
    codeHash: "0x9a5c0cdd56325bef0e48cdab071a4b6a7f877e1271c2e08510998d724a038bb3",
    codeBytes: 5820,
    use: "read",
  },
  permit2: {
    name: "Uniswap Permit2",
    address: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    codeHash: "0xa67739abc3ede9dbdc0491636c67d6a14ac07fab9030c3f509b1eb7b11dff8ed",
    codeBytes: 9152,
    use: "later",
  },
  universalRouter: {
    name: "Uniswap Universal Router 2.1.2 (provisional)",
    address: "0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40",
    codeHash: "0x816c75fe7f6ccf8fe8b14825091e8dff301fe7ffd4b962f89b2981a747facc08",
    codeBytes: 24380,
    // Phase 4.3: its calldata is built and SIMULATED (eth_call), never sent. Code re-checked per quote.
    use: "read",
  },
} as const satisfies Record<string, RegistryContract>;

export type RegistryKey = keyof typeof REGISTRY;

export const REGISTRY_ENTRIES: readonly RegistryContract[] = Object.values(REGISTRY);
