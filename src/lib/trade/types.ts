/**
 * What the trade registry can say about one token. Type-only (no runtime code), so UI code may
 * import it. A token is exactly one of three things, and nothing else is ever inferred:
 *
 *  - `supported`: every on-chain check passed at one pinned block, read from two independent RPC
 *    endpoints that agreed byte for byte. This is the ONLY status that may ever lead to a trade
 *    flow, and it still proves nothing about the token's price, safety or honesty.
 *  - `unsupported`: the chain itself answered, and the answer is that the token is outside the
 *    approved scope (for example it is not a launch token of the registry's Clanker v5 factory, or
 *    its pool is not paired with native ETH). Definitive for that block.
 *  - `unverifiable`: we could not establish either. RPC down, endpoints disagreeing, the wrong
 *    chain, a registry contract whose code changed, or on-chain data that contradicts itself.
 *    Treat as "do not trade". Never retry-until-it-says-supported on the client.
 *
 * Clanker API fields are never an input to this verdict.
 */
export type TradeUnsupportedReason =
  /**
   * `factory.isLaunchToken(token)` is false for the pinned Clanker v5 factory. This covers every
   * token that factory did not launch, INCLUDING tokens the Clanker API labels `clanker_tax` that
   * came from an older tax factory and hook (seen live: factory 0xcA11...cA16, config version 8).
   * Those are out of scope on purpose; it is not a claim that they are not Clanker tokens.
   */
  | "not_registry_launch_token"
  | "not_eth_pair"
  | "unsupported_decimals"
  /**
   * The token or its pool uses a dividend tracker (or dividends are enabled). Every transfer and
   * swap of such a token calls a separate per-token contract that is not in the pinned registry
   * and whose code is not verified here, so it is NOT treated as tradeable.
   */
  | "dividend_tracker"
  | "pool_not_initialized"
  | "no_liquidity";

export type TradeUnverifiableReason =
  | "rpc_unavailable"
  | "rpc_disagreement"
  | "chain_mismatch"
  | "insufficient_endpoints"
  | "registry_mismatch"
  | "inconsistent_onchain_data"
  | "fixture_mode"
  /**
   * The pinned block was no longer the canonical block at its height on some endpoint when the
   * job re-checked it after its last read (a reorg while the job ran), so nothing is shown.
   */
  | "block_reorged"
  // Quote-time reasons (Phase 4.2):
  /** The pinned block is too old (or too far in the future) against this server's clock. */
  | "stale_chain"
  /** The Quoter reverted, or answered with something we cannot decode or sanity-check. */
  | "quote_failed"
  /**
   * The quote could not be split into tax and price impact by an independent calculation (for
   * example the trade crosses liquidity ranges), so no impact figure is given at all.
   */
  | "price_impact_unverified"
  /** The server's trade policy settings are invalid, so no quote is given. */
  | "policy_misconfigured"
  /** Too many quotes are in flight. Retry shortly. */
  | "busy"
  // Simulation-time reasons (Phase 4.3):
  /** The quote's own validity window ran out before the simulation finished. */
  | "quote_expired"
  /** The calldata that was built did not pass independent verification, so it is not simulated. */
  | "calldata_verification_failed"
  /** The simulated transaction reverted, or returned something unexpected. */
  | "simulation_failed"
  /** The simulation did not reproduce the quote exactly (output or revert shape). */
  | "simulation_mismatch";

export interface TradeBlock {
  number: number;
  hash: `0x${string}`;
  /** Unix seconds. */
  timestamp: number;
}

export interface TradePoolKey {
  currency0: `0x${string}`;
  currency1: `0x${string}`;
  fee: number;
  tickSpacing: number;
  hooks: `0x${string}`;
}

export interface TradeSupported {
  status: "supported";
  token: `0x${string}`;
  chainId: 8453;
  pair: "ETH";
  poolKey: TradePoolKey;
  /** keccak256(abi.encode(poolKey)), recomputed here and equal to the factory's and hook's id. */
  poolId: `0x${string}`;
  factory: `0x${string}`;
  hook: `0x${string}`;
  poolManager: `0x${string}`;
  block: TradeBlock;
  /**
   * The creator-set rates the hook stores, on its `rateScale` (1e8 = 100%). This is the creator's
   * tax only: not a total trading cost (see TAX_NOTE).
   */
  tax: { buyRate: number; sellRate: number; rateScale: 100000000 };
  /**
   * The hook's own view of the BUY side right now, on its internal 1e24 scale. A non-zero
   * `surchargeRate` means the launch (anti-snipe) surcharge is in force at this block.
   */
  effectiveBuy: {
    quoteRate: string;
    burnRate: string;
    surchargeRate: string;
    exactOutputRestricted: boolean;
  };
  /** Every check that passed, by id, so a reader can see what "supported" actually covers. */
  checks: readonly string[];
}

export interface TradeUnsupported {
  status: "unsupported";
  token: `0x${string}`;
  reason: TradeUnsupportedReason;
  block: TradeBlock;
}

export interface TradeUnverifiable {
  status: "unverifiable";
  token: `0x${string}`;
  reason: TradeUnverifiableReason;
}

export type TradeSupport = TradeSupported | TradeUnsupported | TradeUnverifiable;

// ---- Phase 4.2: quote preview (read-only; nothing here can be signed or sent) ------------------

export type TradeQuoteRefusedReason =
  /** The combined effective buy tax (quote-side plus burn) is above the policy cap. */
  | "tax_too_high"
  /** An anti-snipe launch surcharge is in force (its limit is checked independently). */
  | "surcharge_active"
  /** The price impact is above the policy cap. */
  | "price_impact_too_high"
  /** The pool cannot fill this amount (the Quoter reported NotEnoughLiquidity). */
  | "insufficient_liquidity"
  /** The amount is above the policy's maximum ETH input. */
  | "amount_above_limit";

/** Effective BUY fees at the quoted block, in basis points with two decimals (never rounded down). */
export interface TradeQuoteFees {
  /** Quote-side plus burn rate: the combined tax a buyer pays at this block. */
  combinedBps: number;
  /** The quote-side part (taken from the ETH input). It includes the surcharge. */
  quoteBps: number;
  /** The burn part (taken from the token output). */
  burnBps: number;
  /** The anti-snipe launch surcharge, already included in the quote-side part. */
  surchargeBps: number;
}

export interface TradeQuotePolicy {
  maxTaxBps: number;
  maxSurchargeBps: number;
  maxPriceImpactBps: number;
  warnPriceImpactBps: number;
  /** Decimal wei string. */
  maxAmountInWei: string;
}

export type TradeQuoteWarning = "price_impact_above_warning";

/**
 * A preview of an exact-input buy of the token with native ETH. It is NOT executable: no calldata,
 * router, approval, signature or transaction exists in this phase, and a later phase must quote
 * and verify again on the server before anything is built. Amounts are decimal strings in base
 * units (wei for ETH, 18-decimal units for the token).
 */
export interface TradeQuoted {
  status: "quoted";
  token: `0x${string}`;
  chainId: 8453;
  pair: "ETH";
  side: "buy";
  mode: "exact_input";
  poolId: `0x${string}`;
  block: TradeBlock;
  /** Unix seconds, from this server's clock. */
  quotedAt: number;
  /** The quote must not be used after this time (unix seconds); there is no consumer yet. */
  expiresAt: number;
  validForSeconds: number;
  amountIn: string;
  /** What the Uniswap v4 Quoter returned at the quoted block, after the hook's fees. */
  expectedOut: string;
  slippageBps: number;
  /** floor(expectedOut * (10000 - slippageBps) / 10000). */
  minReceived: string;
  /** amountIn at the pool's spot price, before any fee or price movement. */
  spotOut: string;
  fees: TradeQuoteFees;
  /** 1 - expectedOut / spotOut, in bps (two decimals, rounded up): tax and price impact together. */
  totalShortfallBps: number;
  /** Price impact after removing the tax, in bps (two decimals, rounded up). */
  priceImpactBps: number;
  warnings: readonly TradeQuoteWarning[];
  policy: TradeQuotePolicy;
  /** Every check that passed, by id. */
  checks: readonly string[];
}

export interface TradeQuoteRefused {
  status: "refused";
  token: `0x${string}`;
  reasons: readonly TradeQuoteRefusedReason[];
  /** Absent only when the request was refused before any chain read (amount above the limit). */
  block?: TradeBlock;
  fees?: TradeQuoteFees;
  priceImpactBps?: number;
  policy: TradeQuotePolicy;
}

export type TradeQuote = TradeQuoted | TradeQuoteRefused | TradeUnsupported | TradeUnverifiable;

// ---- Phase 4.3: transaction calldata and simulation (still nothing is signed or sent) -----------

/**
 * A transaction that was BUILT, independently verified, and SIMULATED at one pinned block, for a
 * buy of a verified Clanker v5 token with native ETH. It is NOT signed and NOT sent, and nothing
 * in this app sends it: the bytes are returned so a person or a later, separately reviewed phase
 * can inspect them. A later phase must rebuild and re-verify on the server before anything is
 * signed, and must not reuse these bytes after `expiresAt`.
 */
export interface TradeSimulated {
  status: "simulated";
  token: `0x${string}`;
  chainId: 8453;
  pair: "ETH";
  side: "buy";
  mode: "exact_input";
  poolId: `0x${string}`;
  block: TradeBlock;
  /** The address the simulation ran as, and the only address the tokens can go to. */
  sender: `0x${string}`;
  quotedAt: number;
  expiresAt: number;
  validForSeconds: number;
  /** Unix seconds: the router rejects the transaction after this time. */
  deadline: number;
  amountIn: string;
  /** The Uniswap v4 Quoter's output, reproduced to the wei by the simulation. */
  expectedOut: string;
  slippageBps: number;
  minReceived: string;
  spotOut: string;
  fees: TradeQuoteFees;
  totalShortfallBps: number;
  priceImpactBps: number;
  warnings: readonly TradeQuoteWarning[];
  policy: TradeQuotePolicy;
  /** What was simulated. Not signed, not sent. Decimal wei string for `value`. */
  transaction: { to: `0x${string}`; value: string; data: `0x${string}` };
  /** Every field here was read back out of `transaction.data`, not copied from the request. */
  decoded: {
    command: "V4_SWAP";
    actions: readonly ["SWAP_EXACT_IN_SINGLE", "SETTLE_ALL", "TAKE_ALL"];
    amountIn: string;
    minAmountOut: string;
    deadline: number;
    /** TAKE_ALL pays the transaction's sender: there is no recipient field in the calldata. */
    recipient: "transaction sender";
  };
  simulation: {
    /** The exact calldata ran to completion at the pinned block on every endpoint. */
    succeeded: true;
    /** The output the simulation measured, equal to `expectedOut`. */
    simulatedOut: string;
    endpoints: number;
  };
  checks: readonly string[];
}

export type TradeSwapSimulation =
  TradeSimulated | TradeQuoteRefused | TradeUnsupported | TradeUnverifiable;

// ---- Phase 4.5b PR A: a buy prepared for the person's wallet to send (fork mode only) ---------

/**
 * A buy transaction that was built, independently verified and SIMULATED with the D2 send rules
 * (slippage at most 3%, deadline 60 seconds after the simulated block), for the person's own
 * wallet to send. Produced in fork mode (a local fork of Base with its own chain id, never 8453;
 * `network` "fork") or, when mainnet trading is enabled on the server, on Base itself (`network`
 * "base", `chainId` 8453). The server signs and sends nothing. The browser must check it
 * again (src/lib/trade/buy-view.ts) and must not send it after `expiresAt`.
 */
export interface TradePreparedBuy extends Omit<TradeSimulated, "status" | "chainId"> {
  status: "prepared";
  /** The local fork's chain id (never 8453, fork.ts refuses it), or 8453 when `network` is "base". */
  chainId: number;
  network: TradeNetwork;
}

/** Where a prepared trade is sent: a local fork of Base (its own chain id) or Base mainnet (8453). */
export type TradeNetwork = "fork" | "base";

export type TradePrepareBuy =
  TradePreparedBuy | TradeQuoteRefused | TradeUnsupported | TradeUnverifiable;

/**
 * Where one sent buy stands, read from the chain by hash (read-only). Nothing is ever resent.
 * - `not_found`: no endpoint knows the hash yet (not broadcast yet, or dropped). Not proof of either.
 * - `pending`: seen, not in a block.
 * - `not_canonical`: its receipt's block is no longer the chain's block at that height (a reorg).
 * - `mismatch`: a transaction with this hash exists but is not the buy prepared for this account
 *   and token (sender, target, value or calldata differ).
 * - `failed`: included, and it reverted. No tokens were bought; gas was spent.
 * - `included`: included and succeeded, but fewer than `requiredConfirmations` blocks deep, or the
 *   token transfer to the account has not been seen yet.
 * - `confirmed`: succeeded, in the canonical chain, at least `requiredConfirmations` deep, and the
 *   token was transferred to the account (`received`, token base units).
 */
export type TradeTxState =
  "not_found" | "pending" | "not_canonical" | "mismatch" | "failed" | "included" | "confirmed";

/**
 * Which kind of transaction the person's wallet sent (Phase 4.5b PR C adds the sell and its two
 * exact approvals; the PR #33 follow-up adds the two revocations, each setting one of those
 * approvals back to exactly zero). The status route checks the transaction against exactly this
 * kind.
 */
export type TradeTxKind =
  "buy" | "sell" | "token_approval" | "permit2_approval" | "token_revoke" | "permit2_revoke";

/**
 * The terms an approval or a revocation actually set, read back out of the transaction's own
 * calldata (and, once `confirmed`, also equal to its Approval event). `expiration` (Unix seconds)
 * only for Permit2. A wallet can let the person edit an approval's amount before sending, so the
 * page compares these with what it prepared; it never assumes they match.
 */
export interface TradeTxApprovedTerms {
  /** Decimal token base units. */
  amount: string;
  expiration?: number;
}

export interface TradeTxObserved {
  status: "observed";
  hash: `0x${string}`;
  token: `0x${string}`;
  account: `0x${string}`;
  /** Absent on a buy (Phase 4.5b PR A answers); present for every other kind. */
  kind?: TradeTxKind;
  state: TradeTxState;
  blockNumber: number | null;
  confirmations: number;
  requiredConfirmations: number;
  /** Token base units transferred to the account by this transaction; "0" until seen. */
  received: string;
  /** A sell only: token base units the receipt shows leaving the account; "0" until seen. */
  tokensSent?: string;
  /** A sell only: the ETH the account received, measured on the chain (never estimated). */
  ethReceived?: TradeEthReceived;
  /**
   * Approvals and revocations only, and only once the transaction was recognised as that kind (not
   * for `not_found` or `mismatch`): the terms it set (see `TradeTxApprovedTerms`).
   */
  approved?: TradeTxApprovedTerms;
  /**
   * A sell only, and only once recognised as a sell (not for `not_found` or `mismatch`): the
   * transaction's calldata exactly as it was sent (lower-case hex), so the page can compare it,
   * byte for byte, with the sell it prepared.
   */
  input?: `0x${string}`;
}

/**
 * The ETH a sell paid the account, measured from the account's balance at the block before and the
 * block of the transaction, plus the fee the account paid for it:
 *   received = balance(block) - balance(block - 1) + gasUsed * effectiveGasPrice + l1Fee
 * It is `measured` only when the account sent exactly this one transaction in that block (its
 * nonce moved by one). ETH that someone else sent the account in the same block would still be
 * counted: the chain gives no separate record of native ETH paid by a contract. `l1FeeKnown` is
 * false when the receipt carries no L1 data fee (a local fork does not report one): then `wei`
 * is lower than the real figure by that unknown fee.
 */
export type TradeEthReceived =
  | {
      status: "measured";
      /** Decimal wei. */
      wei: string;
      /** Decimal wei; negative when the account's balance fell. */
      balanceChange: string;
      /** Decimal wei: the L2 execution fee, plus the L1 data fee when known. */
      feePaid: string;
      l1FeeKnown: boolean;
    }
  | {
      status: "unavailable";
      reason: "not_confirmed" | "other_transactions_in_block" | "inconsistent" | "unreadable";
    };

export type TradeTxStatus = TradeTxObserved | TradeUnverifiable;

// ---- Phase 4.5b PR B: sell preview (read-only; nothing here can be signed, approved or sent) -----

/**
 * Why a sell preview was refused. The buy reasons apply to the SELL side of the hook (its sell tax
 * and surcharge), plus one that only sells have: `amount_above_limit` means the expected ETH output
 * is above the policy's ETH maximum, and `shortfall_too_high` means the output falls short of the
 * spot value by more than the tax cap and the price-impact cap together (a sell's price impact
 * cannot be split from its tax here, so the two are limited together).
 */
export type TradeSellRefusedReason = TradeQuoteRefusedReason | "shortfall_too_high";

/** The shortfall is above the combined sell tax plus the price-impact warning level. */
export type TradeSellWarning = "shortfall_above_warning";

/**
 * A quote for an exact-input SELL of the token for native ETH. Amounts are decimal strings in base
 * units: `amountIn` in the token's 18-decimal units, every other amount in wei.
 *
 * `priceImpactBps` is always null ("unavailable"): how the hook splits a sell's fee between the
 * token input and the ETH output has not been verified against the real hook, so the quote is
 * NOT split into tax and price impact. Only the total shortfall against the spot price is given.
 */
export interface TradeSellQuoted {
  status: "quoted";
  token: `0x${string}`;
  chainId: 8453;
  pair: "ETH";
  side: "sell";
  mode: "exact_input";
  poolId: `0x${string}`;
  block: TradeBlock;
  quotedAt: number;
  expiresAt: number;
  validForSeconds: number;
  /** Token units sold. */
  amountIn: string;
  /** Wei of ETH: what the Uniswap v4 Quoter returned at the quoted block, after the hook's fees. */
  expectedOut: string;
  slippageBps: number;
  /** floor(expectedOut * (10000 - slippageBps) / 10000), wei. */
  minReceived: string;
  /** Wei: `amountIn` at the pool's spot price, before any fee or price movement. */
  spotOut: string;
  /** The hook's effective SELL rates at this block (see TradeQuoteFees; the split is unverified). */
  fees: TradeQuoteFees;
  /** 1 - expectedOut / spotOut, in bps (two decimals, rounded up): tax and price impact together. */
  totalShortfallBps: number;
  priceImpactBps: null;
  warnings: readonly TradeSellWarning[];
  policy: TradeQuotePolicy;
  checks: readonly string[];
}

export interface TradeSellRefused {
  status: "refused";
  token: `0x${string}`;
  side: "sell";
  reasons: readonly TradeSellRefusedReason[];
  block?: TradeBlock;
  fees?: TradeQuoteFees;
  totalShortfallBps?: number;
  policy: TradeQuotePolicy;
}

export type TradeSellQuote =
  TradeSellQuoted | TradeSellRefused | TradeUnsupported | TradeUnverifiable;

/** What the sender would still have to do before this sell could run. Each is a separate step. */
export type TradeSellMissing =
  /** The sender holds fewer tokens than `amountIn`. */
  | "token_balance"
  /** The token's allowance from the sender to Permit2 is below `amountIn`. */
  | "token_approval_to_permit2"
  /** Permit2's allowance from the sender to the Universal Router, for this token, is below `amountIn`. */
  | "permit2_allowance"
  /** That Permit2 allowance expires before the transaction's deadline. */
  | "permit2_allowance_expiry";

/**
 * The sender's on-chain position for this sell, read at the quoted block. The sender is an
 * unauthenticated address claim: these are public facts about that address, not proof that the
 * person asking controls it. Nothing here can grant or change an approval.
 */
export interface TradeSellReadiness {
  /** Token units the sender holds. */
  balance: string;
  /** Token units the sender lets Permit2 move (`token.allowance(sender, Permit2)`). */
  tokenAllowanceToPermit2: string;
  /** Permit2's record for (sender, token, Universal Router). */
  permit2Allowance: { amount: string; expiration: number; nonce: number };
  /** Every step that is still missing; empty means the sender could sell this amount now. */
  missing: readonly TradeSellMissing[];
  ready: boolean;
}

/**
 * A read-only SELL preview: the quote, the calldata the pinned Universal Router would need (built
 * and verified two ways, but NOT returned and never signed or sent), and simulations at the same
 * pinned block. The control simulation (an unreachable minimum) must reproduce the quote to the
 * wei; it needs no balance or approval because the router checks the output before it collects the
 * tokens. The full simulation from the sender runs only when the sender already holds the tokens
 * and every approval is in place; otherwise it is `skipped_not_ready` and `readiness.missing` says
 * why. This app cannot approve anything or send the transaction.
 */
export interface TradeSellPreviewed extends Omit<TradeSellQuoted, "status" | "checks"> {
  status: "sell_previewed";
  sender: `0x${string}`;
  /** Unix seconds: the router would reject the transaction after this time (block time + 60 s). */
  deadline: number;
  /** Every field was read back out of the built calldata, not copied from the request. */
  decoded: {
    command: "V4_SWAP";
    actions: readonly ["SWAP_EXACT_IN_SINGLE", "SETTLE_ALL", "TAKE_ALL"];
    amountIn: string;
    minAmountOut: string;
    deadline: number;
    /** TAKE_ALL pays the transaction's sender: there is no recipient field in the calldata. */
    recipient: "transaction sender";
    /** SETTLE_ALL collects the tokens from the sender through Permit2. */
    payer: "transaction sender via Permit2";
  };
  readiness: TradeSellReadiness;
  simulation: {
    /** The control simulation reproduced `expectedOut` to the wei on every endpoint. */
    control: "reproduced_quote";
    /** The exact transaction from the sender ran to completion, or was not run (not ready). */
    full: "succeeded" | "skipped_not_ready";
    simulatedOut: string;
    endpoints: number;
  };
  checks: readonly string[];
}

export type TradeSellPreview =
  TradeSellPreviewed | TradeSellRefused | TradeUnsupported | TradeUnverifiable;

// ---- Phase 4.5b PR C: a sell prepared for the person's wallet to send (fork mode only) ----------

/**
 * An exact approval the wallet may send before a sell, each exactly `amount` (the sell's
 * `amountIn`), never unlimited:
 * - `token_to_permit2`: the token's ERC-20 approve, spender Permit2, for `amount`
 * - `permit2_to_router`: Permit2's own approve of the Universal Router for this token and `amount`, where
 *   `expiration` is the pinned block's timestamp plus `PERMIT2_APPROVAL_SECONDS` (30 minutes)
 * Both addresses are the pinned registry's. No Permit2 message is ever signed.
 */
export type TradeSellApproval =
  | {
      kind: "token_to_permit2";
      token: `0x${string}`;
      spender: `0x${string}`;
      amount: string;
    }
  | {
      kind: "permit2_to_router";
      token: `0x${string}`;
      spender: `0x${string}`;
      amount: string;
      expiration: number;
    };

/**
 * A sell built, verified and simulated with the D2 send rules, for the person's wallet. In fork mode
 * (`chainId` is the fork's, never 8453) or, when mainnet trading is enabled, on Base (`network`
 * "base", `chainId` 8453). `transaction` is present only when the sender
 * holds the tokens, every approval is in place and the exact transaction simulated successfully;
 * otherwise `approvals` lists the exact approvals still missing (none when the balance is short).
 * The server signs and sends nothing; the browser checks it again (src/lib/trade/sell-send-view.ts)
 * and must not send it after `expiresAt`.
 */
export interface TradePreparedSell extends Omit<TradeSellPreviewed, "status" | "chainId"> {
  status: "sell_prepared";
  chainId: number;
  network: TradeNetwork;
  transaction: { to: `0x${string}`; value: "0"; data: `0x${string}` } | null;
  approvals: readonly TradeSellApproval[];
}

export type TradePrepareSell =
  TradePreparedSell | TradeSellRefused | TradeUnsupported | TradeUnverifiable;
