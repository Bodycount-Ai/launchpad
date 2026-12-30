import { BASE_CHAIN_ID } from "@/lib/site";
import {
  BUY_CALLDATA_HEX_LENGTH,
  MAX_BUY_VALUE_WEI,
  PERMIT2_APPROVAL_SECONDS,
  PERMIT2_APPROVE_SELECTOR,
  PINNED_PERMIT2_ADDRESS,
  PINNED_ROUTER_ADDRESS,
  ROUTER_EXECUTE_SELECTOR,
  SELL_WORDS,
  TOKEN_APPROVE_SELECTOR,
} from "@/lib/trade/router";
import {
  CLAIM_FOR_SELECTOR,
  CREATE_LAUNCH_SELECTOR,
  CREATOR_SHARE_PERCENT,
  LAUNCH_RATE_PER_PERCENT,
  LAUNCH_WORDS,
  MAX_LAUNCH_VALUE_WEI,
  PINNED_FACTORY_ADDRESS,
  PINNED_FEE_ESCROW_ADDRESS,
  PLATFORM_FEE_RECIPIENT,
  PLATFORM_FEE_SHARE_PERCENT,
  splitAttribution,
} from "@/lib/launch/pinned";
import { isEvmAddress } from "@/lib/validation";

/**
 * The wallet requests Bodycount's own code makes. Every call goes through the private `send`
 * below, which refuses any method not on this list before the provider is touched. `send` is NOT
 * exported: the only public ways to reach a provider are the narrowly typed functions in this file
 * (accounts, chain id, switch to Base, ETH balance, ERC-20 `balanceOf` and `decimals`), each of
 * which fixes its own method and builds its own parameters. There is no exported function that
 * takes a method name or free-form parameters, so this module cannot be used to sign, send a
 * transaction, approve, watch a token or add a chain (Phase 3 is connect and read only).
 *
 * Phase 4.5b PR A (owner-approved for implementation and LOCAL FORK testing only) adds exactly one
 * way to ask a wallet to send something: `sendVerifiedBuy`. It sends one shape of transaction, an
 * ETH buy to the pinned Universal Router in this app's one calldata layout, on a chain that is NOT
 * Base mainnet (the fork has its own chain id), and it is called only by the wallet controller,
 * which re-reads the chain and account first. It never retries and never resubmits. (Base mainnet:
 * see the owner decision of 2026-12-16 below; it needs an explicit `network: "base"` tag.)
 *
 * That is a property of THIS module, not a guarantee about the repository: other code could still
 * reach a provider by evading the guards. `tests/security-guards.test.ts` fails the build on the
 * common ways (another wallet method name outside this file, a `.request()` call elsewhere,
 * `window.ethereum` read outside `src/lib/wallet/`, a wallet library), but it is a tripwire that a
 * determined contributor can bypass (string building, destructuring, `Reflect.apply`), and it will
 * not see signing done through a library that hides the method names. Code review and the separate
 * Phase 4 security review are the real controls. Specifications read for this module (2026-12):
 * EIP-1193 (Final), EIP-6963 (Final), EIP-1102 (`eth_requestAccounts`, Stagnant) and EIP-3326
 * (`wallet_switchEthereumChain`, Stagnant).
 *
 * Phase 4.5b PR C (owner-approved for implementation and LOCAL FORK testing only) adds three more
 * fixed shapes, each built or checked here from typed inputs, never from free-form calldata:
 * `sendVerifiedSell` (a token-for-ETH sell to the pinned router, no ETH attached),
 * `sendTokenApproval` (the token's ERC-20 approve, spender the pinned Permit2, an exact non-zero
 * amount) and `sendPermit2Approval` (Permit2's on-chain approve of the pinned router for one token,
 * an exact non-zero amount, expiring within 30 minutes). The PR #33 follow-up (M-2) adds two
 * revocations that can only set zero: `sendTokenRevoke` (the token's approve of Permit2 for 0) and
 * `sendPermit2Revoke` (Permit2's approve of the pinned router for amount 0, expiration 0). All six
 * go through the one private `submitVerified`, the only place the send method is named in a call. There is still no
 * function here that signs a message or typed data (no Permit2 signature).
 *
 * Base mainnet (owner decision 2026-12-16, risk accepted without an independent security review):
 * the same six fixed shapes may be sent on Base (chain id 8453), but only when the request says
 * `network: "base"` explicitly. A request without it is a fork send and is still refused on 8453,
 * so nothing reaches Base by accident. The wallet controller asks for "base" only from its mainnet
 * sessions, which the panels open only when the server has mainnet trading enabled.
 */
export const WALLET_METHODS = [
  "eth_requestAccounts",
  "eth_accounts",
  "eth_chainId",
  "wallet_switchEthereumChain",
  // Read-only balance reads (stage 3.2). `eth_call` is a simulation, and it is reachable only
  // through the private callToken, which only readTokenBalance and readTokenDecimals call, with
  // calldata built here from a fixed selector.
  "eth_getBalance",
  "eth_call",
  // Phase 4.5b PR A/C and the PR #33 follow-up: reachable only through submitVerified, which only
  // the six verified senders call (tests/guards.ts checks that).
  "eth_sendTransaction",
] as const;
export type WalletMethod = (typeof WALLET_METHODS)[number];

/** The minimal EIP-1193 surface we rely on. `on` and `removeListener` are required by EIP-1193. */
export interface Eip1193Provider {
  request(args: { method: string; params?: readonly unknown[] | object }): Promise<unknown>;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
}

/**
 * ERC-20 `balanceOf(address)` and `decimals()`: the first 4 bytes of keccak256 of the signature.
 * They are checked against an independent keccak implementation in rpc.test.ts.
 */
export const BALANCE_OF_SELECTOR = "0x70a08231";
export const DECIMALS_CALLDATA = "0x313ce567";
/** Most decimals we will format with; ERC-20 allows up to 255 but real tokens use far fewer. */
export const MAX_DECIMALS = 36;

/** Hex chain id of Base (0x2105), derived from the single source of truth. */
export const BASE_CHAIN_ID_HEX = `0x${BASE_CHAIN_ID.toString(16)}`;

/** Most accounts we will look at in one answer; the first is the one we use. */
const MAX_ACCOUNTS = 100;
/** Silent reads must not hang the UI forever; account access prompts may wait for the user. */
const READ_TIMEOUT_MS = 15_000;

export class WalletDataError extends Error {
  constructor() {
    super("wallet returned unexpected data");
  }
}

/** A hex quantity as defined for `eth_chainId`: 0x-prefixed, no leading zeros, at most 64 bits. */
const HEX_QUANTITY = /^0x(0|[1-9a-fA-F][0-9a-fA-F]{0,15})$/;

/** The chain id as a bigint, or null when the value is not a canonical hex string. */
export function parseChainId(value: unknown): bigint | null {
  return typeof value === "string" && HEX_QUANTITY.test(value) ? BigInt(value) : null;
}

/**
 * A hex quantity such as `eth_getBalance` returns: canonical (no leading zeros) and at most 256
 * bits, as a bigint. Null for anything else.
 */
export function parseQuantity(value: unknown): bigint | null {
  return typeof value === "string" && /^0x(0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value)
    ? BigInt(value)
    : null;
}

/**
 * One ABI word as `eth_call` returns for a uint256: exactly 32 bytes of hex. An empty answer
 * (`0x`, what a call to an address without code returns) is NOT zero and is rejected here.
 */
export function parseWord(value: unknown): bigint | null {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value) ? BigInt(value) : null;
}

export function isBaseChain(chainId: bigint | null): boolean {
  return chainId !== null && chainId === BigInt(BASE_CHAIN_ID);
}

/** Lower-cased addresses, or null when the answer is not an array of valid addresses. */
export function parseAccounts(value: unknown): `0x${string}`[] | null {
  if (!Array.isArray(value) || value.length > MAX_ACCOUNTS) return null;
  const out: `0x${string}`[] = [];
  for (const item of value) {
    if (!isEvmAddress(item)) return null;
    out.push(item.toLowerCase() as `0x${string}`);
  }
  return out;
}

export type WalletErrorKind =
  "rejected" | "pending" | "unauthorized" | "unsupported" | "disconnected" | "other";

/**
 * Classify a provider error by its numeric code only (EIP-1193: 4001 rejected, 4100 unauthorized,
 * 4200 unsupported, 4900 and 4901 disconnected; -32002 is the widespread "request already
 * pending" code, and -32601 "method not found"). The error's message is wallet-controlled text
 * and is never shown.
 */
export function walletErrorKind(error: unknown): WalletErrorKind {
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  switch (code) {
    case 4001:
      return "rejected";
    case -32002:
      return "pending";
    case 4100:
      return "unauthorized";
    case 4200:
    case -32601:
      return "unsupported";
    case 4900:
    case 4901:
      return "disconnected";
    default:
      return "other";
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("wallet request timed out")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        // Rejected as-is: callers classify wallet errors by their numeric code (walletErrorKind).
        reject(e);
      },
    );
  });
}

/**
 * The single place a provider is called. PRIVATE on purpose (see the header). Refuses methods
 * outside the allowlist (also at run time, in case a type is ever bypassed) and never passes
 * caller-built request objects through. Every call site in this file names its method as a string
 * literal; tests/guards.ts checks that.
 */
async function send(
  provider: Eip1193Provider,
  method: WalletMethod,
  params?: readonly unknown[],
): Promise<unknown> {
  if (!(WALLET_METHODS as readonly string[]).includes(method)) {
    throw new Error("wallet method not allowed");
  }
  return params === undefined ? provider.request({ method }) : provider.request({ method, params });
}

/** Ask the wallet for account access. May open the wallet's own prompt; waits for the user. */
export async function requestAccounts(provider: Eip1193Provider): Promise<`0x${string}`[]> {
  const accounts = parseAccounts(await send(provider, "eth_requestAccounts"));
  if (!accounts) throw new WalletDataError();
  return accounts;
}

/** The accounts the wallet already exposes to this site (no prompt). */
export async function getAccounts(provider: Eip1193Provider): Promise<`0x${string}`[]> {
  const accounts = parseAccounts(
    await withTimeout(send(provider, "eth_accounts"), READ_TIMEOUT_MS),
  );
  if (!accounts) throw new WalletDataError();
  return accounts;
}

/** The wallet's active chain id, or null if it did not answer with a canonical hex string. */
export async function getChainId(provider: Eip1193Provider): Promise<bigint | null> {
  return parseChainId(await withTimeout(send(provider, "eth_chainId"), READ_TIMEOUT_MS));
}

/**
 * Ask the wallet to make Base its active chain (EIP-3326). The wallet shows its own prompt. We
 * never try to ADD a chain: that would let us name an RPC URL, which is not read-only behaviour.
 */
export async function switchToBase(provider: Eip1193Provider): Promise<void> {
  await send(provider, "wallet_switchEthereumChain", [{ chainId: BASE_CHAIN_ID_HEX }]);
}

/** Shape check for anything claiming to be an EIP-1193 provider. */
export function isProvider(value: unknown): value is Eip1193Provider {
  if (typeof value !== "object" || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.request === "function" &&
    typeof p.on === "function" &&
    typeof p.removeListener === "function"
  );
}

/** The account's ETH balance in wei, as the wallet's connection reports it. */
export async function getEthBalance(provider: Eip1193Provider, owner: string): Promise<bigint> {
  if (!isEvmAddress(owner)) throw new WalletDataError();
  const balance = parseQuantity(
    await withTimeout(
      send(provider, "eth_getBalance", [owner.toLowerCase(), "latest"]),
      READ_TIMEOUT_MS,
    ),
  );
  if (balance === null) throw new WalletDataError();
  return balance;
}

/** The only two token calls that exist. Calldata is built from these, never passed in. */
type TokenCall = { kind: "balanceOf"; owner: string } | { kind: "decimals" };

function encodeTokenCall(call: TokenCall): string {
  if (call.kind === "decimals") return DECIMALS_CALLDATA;
  if (!isEvmAddress(call.owner)) throw new WalletDataError();
  return `${BALANCE_OF_SELECTOR}${call.owner.slice(2).toLowerCase().padStart(64, "0")}`;
}

/** `eth_call` for one of the two TokenCalls. Private: only readToken* below call it. */
async function callToken(provider: Eip1193Provider, token: string, call: TokenCall) {
  if (!isEvmAddress(token)) throw new WalletDataError();
  const data = encodeTokenCall(call);
  const word = parseWord(
    await withTimeout(
      send(provider, "eth_call", [{ to: token.toLowerCase(), data }, "latest"]),
      READ_TIMEOUT_MS,
    ),
  );
  if (word === null) throw new WalletDataError();
  return word;
}

/** An ERC-20 balance in the token's smallest unit. Throws if the token does not answer sanely. */
export async function readTokenBalance(
  provider: Eip1193Provider,
  token: string,
  owner: string,
): Promise<bigint> {
  return callToken(provider, token, { kind: "balanceOf", owner });
}

/** An ERC-20's `decimals()`, accepted only in 0 to MAX_DECIMALS. */
export async function readTokenDecimals(provider: Eip1193Provider, token: string): Promise<number> {
  const decimals = await callToken(provider, token, { kind: "decimals" });
  if (decimals > BigInt(MAX_DECIMALS)) throw new WalletDataError();
  return Number(decimals);
}

/** The one transaction a wallet may be asked to send (see `sendVerifiedBuy`). */
export interface VerifiedBuyRequest {
  /** The connected account. The wallet signs as this address, and the tokens go to it. */
  from: `0x${string}`;
  /** Must be the pinned router. */
  to: string;
  /** Wei of ETH attached. */
  value: bigint;
  /** The buy calldata, lower-case hex, exactly `BUY_CALLDATA_HEX_LENGTH` long. */
  data: string;
  /** The chain the wallet must be on: the local fork's id, or 8453 with `network` "base". */
  chainId: bigint;
  /**
   * Which network this send is for. Absent means the local fork, which can never be Base's 8453.
   * "base" (mainnet trading, only when the server enables it) requires exactly 8453.
   */
  network?: SendNetwork;
}

/**
 * Thrown by any verified send (`sendVerifiedBuy`, `sendVerifiedSell`, `sendTokenApproval`,
 * `sendPermit2Approval`) BEFORE the wallet is asked: nothing was sent. (The name is from PR A.)
 */
export class BuyRefusedError extends Error {
  constructor() {
    super("transaction refused before it reached the wallet");
  }
}

/**
 * The network a verified send is for. "fork" (the default when absent): the local fork, whose chain
 * id is never Base's. "base": Base mainnet, chain id exactly 8453, used only when the server has
 * mainnet trading enabled (src/server/trade/mainnet.ts) and the wallet controller's mainnet
 * sessions ask for it.
 */
export type SendNetwork = "fork" | "base";

/** A send's chain id must match its network: Base mainnet if and only if 8453. */
function sendChainOk(chainId: bigint, network: SendNetwork | undefined): boolean {
  if (network !== undefined && network !== "fork" && network !== "base") return false;
  if (network === "base") return chainId === BigInt(BASE_CHAIN_ID);
  return chainId > BigInt(0) && chainId !== BigInt(BASE_CHAIN_ID);
}

const BUY_DATA = /^0x[0-9a-f]+$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

/**
 * Ask the wallet to send ONE verified buy (Phase 4.5b PR A). Everything is checked again here,
 * before the provider is touched (a failure throws `BuyRefusedError`, and nothing was sent): the sender is an address, the target is the pinned router, the
 * value is positive and below the policy ceiling, the calldata is the buy layout's exact length and
 * starts with `execute`, and the chain matches the network (Base mainnet only with `network:
 * "base"`). The request names `chainId`, so a wallet
 * on another chain refuses it. There is no timeout (the wallet waits for the person) and no retry:
 * whatever happens after the wallet is asked, the caller must treat the outcome as unknown unless
 * this returns a hash or the wallet says the person rejected it (code 4001).
 */
export async function sendVerifiedBuy(
  provider: Eip1193Provider,
  tx: VerifiedBuyRequest,
): Promise<`0x${string}`> {
  if (!isEvmAddress(tx.from)) throw new BuyRefusedError();
  if (tx.to.toLowerCase() !== PINNED_ROUTER_ADDRESS) throw new BuyRefusedError();
  if (tx.value <= BigInt(0) || tx.value > MAX_BUY_VALUE_WEI) throw new BuyRefusedError();
  if (
    !BUY_DATA.test(tx.data) ||
    tx.data.length !== BUY_CALLDATA_HEX_LENGTH ||
    !tx.data.startsWith(ROUTER_EXECUTE_SELECTOR)
  ) {
    throw new BuyRefusedError();
  }
  return submitVerified(provider, {
    from: tx.from,
    to: PINNED_ROUTER_ADDRESS,
    value: tx.value,
    data: tx.data,
    chainId: tx.chainId,
    network: tx.network,
  });
}

/**
 * The single place a wallet is asked to send (PRIVATE: only the six verified senders call it,
 * tests/guards.ts checks that). It refuses a chain id that does not match the request's network
 * (8453 unless `network` is "base", only 8453 when it is) and a sender that is not an address once
 * more, then asks once: no timeout, no retry.
 */
async function submitVerified(
  provider: Eip1193Provider,
  tx: {
    from: string;
    to: string;
    value: bigint;
    data: string;
    chainId: bigint;
    network: SendNetwork | undefined;
  },
): Promise<`0x${string}`> {
  if (!isEvmAddress(tx.from) || !isEvmAddress(tx.to) || !BUY_DATA.test(tx.data)) {
    throw new BuyRefusedError();
  }
  if (tx.value < BigInt(0)) throw new BuyRefusedError();
  if (!sendChainOk(tx.chainId, tx.network)) throw new BuyRefusedError();
  const hash = await send(provider, "eth_sendTransaction", [
    {
      from: tx.from.toLowerCase(),
      to: tx.to.toLowerCase(),
      value: `0x${tx.value.toString(16)}`,
      data: tx.data,
      chainId: `0x${tx.chainId.toString(16)}`,
    },
  ]);
  // The wallet was asked: an answer that is not a hash does not mean nothing was sent.
  if (typeof hash !== "string" || !TX_HASH.test(hash)) throw new WalletDataError();
  return hash.toLowerCase() as `0x${string}`;
}

// ---- Phase 4.5b PR C: a sell and its two exact approvals (local fork; Base with network "base")

const UINT160_MAX = (BigInt(1) << BigInt(160)) - BigInt(1);
const UINT256_MAX = (BigInt(1) << BigInt(256)) - BigInt(1);
/** Slack for the wallet's clock against the fork's block time when checking an expiration. */
const PERMIT2_CLOCK_SLACK_SECONDS = 300;

const word = (n: bigint) => n.toString(16).padStart(64, "0");
const addressWord = (address: string) => `${"0".repeat(24)}${address.slice(2).toLowerCase()}`;
const calldataWord = (data: string, index: number) =>
  data.slice(10 + index * 64, 10 + index * 64 + 64);

/** A sell for the wallet to send (see `sendVerifiedSell`). */
export interface VerifiedSellRequest {
  from: `0x${string}`;
  /** Must be the pinned router. */
  to: string;
  /** The token being sold: must be the pool's currency1 and the settle currency in the calldata. */
  token: string;
  /** The sell calldata, lower-case hex, exactly `BUY_CALLDATA_HEX_LENGTH` long. */
  data: string;
  chainId: bigint;
  /** As in `VerifiedBuyRequest`: absent means the local fork; "base" requires 8453. */
  network?: SendNetwork;
}

/**
 * Ask the wallet to send ONE verified SELL (Phase 4.5b PR C). Checked here before the provider is
 * touched: the target is the pinned router, no ETH is attached, the calldata is the shared layout's
 * exact length and starts with `execute`, and its words say: pool currency0 is native ETH, currency1
 * is `token`, the direction is token to ETH (zeroForOne false), SETTLE_ALL pays `token` for at most
 * the swap's exact input, and TAKE_ALL takes native ETH. The minimum output and the deadline are the
 * server's (verified by the page with `parsePreparedSell`), enforced on-chain by the router.
 */
export async function sendVerifiedSell(
  provider: Eip1193Provider,
  tx: VerifiedSellRequest,
): Promise<`0x${string}`> {
  if (!isEvmAddress(tx.from) || !isEvmAddress(tx.token)) throw new BuyRefusedError();
  if (tx.to.toLowerCase() !== PINNED_ROUTER_ADDRESS) throw new BuyRefusedError();
  if (
    !BUY_DATA.test(tx.data) ||
    tx.data.length !== BUY_CALLDATA_HEX_LENGTH ||
    !tx.data.startsWith(ROUTER_EXECUTE_SELECTOR)
  ) {
    throw new BuyRefusedError();
  }
  const token = addressWord(tx.token);
  const zero = "0".repeat(64);
  const amountIn = calldataWord(tx.data, SELL_WORDS.amountIn);
  if (
    calldataWord(tx.data, SELL_WORDS.key0) !== zero ||
    calldataWord(tx.data, SELL_WORDS.key1) !== token ||
    calldataWord(tx.data, SELL_WORDS.zeroForOne) !== zero ||
    calldataWord(tx.data, SELL_WORDS.settleCurrency) !== token ||
    calldataWord(tx.data, SELL_WORDS.settleMax) !== amountIn ||
    calldataWord(tx.data, SELL_WORDS.takeCurrency) !== zero ||
    amountIn === zero
  ) {
    throw new BuyRefusedError();
  }
  return submitVerified(provider, {
    from: tx.from,
    to: PINNED_ROUTER_ADDRESS,
    value: BigInt(0),
    data: tx.data,
    chainId: tx.chainId,
    network: tx.network,
  });
}

/** An exact token approval to Permit2 (see `sendTokenApproval`). */
export interface TokenApprovalRequest {
  from: `0x${string}`;
  token: string;
  /** Exactly the sell's amount, in token base units. Never unlimited. */
  amount: bigint;
  chainId: bigint;
  /** As in `VerifiedBuyRequest`: absent means the local fork; "base" requires 8453. */
  network?: SendNetwork;
}

/**
 * Ask the wallet to send ONE ERC-20 approve on `token` with the pinned Permit2 as spender, for
 * exactly `amount` (non-zero, below the uint256 maximum, so never the "unlimited" value). The
 * calldata is built here from the fixed selector; nothing is taken from the server or a page.
 */
export async function sendTokenApproval(
  provider: Eip1193Provider,
  tx: TokenApprovalRequest,
): Promise<`0x${string}`> {
  if (!isEvmAddress(tx.from) || !isEvmAddress(tx.token)) throw new BuyRefusedError();
  const token = tx.token.toLowerCase();
  if (token === PINNED_PERMIT2_ADDRESS || token === PINNED_ROUTER_ADDRESS) {
    throw new BuyRefusedError();
  }
  if (tx.amount <= BigInt(0) || tx.amount >= UINT256_MAX) throw new BuyRefusedError();
  return submitVerified(provider, {
    from: tx.from,
    to: token,
    value: BigInt(0),
    data: `${TOKEN_APPROVE_SELECTOR}${addressWord(PINNED_PERMIT2_ADDRESS)}${word(tx.amount)}`,
    chainId: tx.chainId,
    network: tx.network,
  });
}

/** An exact Permit2 approval of the pinned router for one token (see `sendPermit2Approval`). */
export interface Permit2ApprovalRequest {
  from: `0x${string}`;
  token: string;
  /** Exactly the sell's amount, in token base units, below the uint160 maximum. */
  amount: bigint;
  /** Unix seconds, from the prepared sell: its pinned block's timestamp plus 30 minutes. */
  expiration: number;
  chainId: bigint;
  /** As in `VerifiedBuyRequest`: absent means the local fork; "base" requires 8453. */
  network?: SendNetwork;
  /** This device's clock, Unix seconds (the caller reads it; tests set it). */
  nowSeconds: number;
}

/**
 * Ask the wallet to send ONE on-chain Permit2 approve: (token, spender = the pinned router,
 * exactly `amount`, `expiration`). The amount is non-zero and below uint160's maximum (Permit2
 * treats the maximum as unlimited); the expiration is in the future and at most 30 minutes (plus a
 * small clock slack) away by this device's clock. Calldata is built here. No signature: Permit2's
 * signed permits are never used.
 */
export async function sendPermit2Approval(
  provider: Eip1193Provider,
  tx: Permit2ApprovalRequest,
): Promise<`0x${string}`> {
  if (!isEvmAddress(tx.from) || !isEvmAddress(tx.token)) throw new BuyRefusedError();
  const token = tx.token.toLowerCase();
  if (token === PINNED_PERMIT2_ADDRESS || token === PINNED_ROUTER_ADDRESS) {
    throw new BuyRefusedError();
  }
  if (tx.amount <= BigInt(0) || tx.amount >= UINT160_MAX) throw new BuyRefusedError();
  if (
    !Number.isSafeInteger(tx.expiration) ||
    !Number.isSafeInteger(tx.nowSeconds) ||
    tx.expiration <= tx.nowSeconds ||
    tx.expiration > tx.nowSeconds + PERMIT2_APPROVAL_SECONDS + PERMIT2_CLOCK_SLACK_SECONDS
  ) {
    throw new BuyRefusedError();
  }
  return submitVerified(provider, {
    from: tx.from,
    to: PINNED_PERMIT2_ADDRESS,
    value: BigInt(0),
    data: `${PERMIT2_APPROVE_SELECTOR}${addressWord(token)}${addressWord(PINNED_ROUTER_ADDRESS)}${word(tx.amount)}${word(BigInt(tx.expiration))}`,
    chainId: tx.chainId,
    network: tx.network,
  });
}

// ---- PR #33 follow-up (M-2): revoking the two sell approvals (local fork; Base with network "base")

/** A revocation of one of the two sell approvals for one token (see the two senders below). */
export interface RevokeRequest {
  from: `0x${string}`;
  /** The token whose approval is set back to zero. */
  token: string;
  chainId: bigint;
  /** As in `VerifiedBuyRequest`: absent means the local fork; "base" requires 8453. */
  network?: SendNetwork;
}

/**
 * Ask the wallet to send ONE ERC-20 approve on `token` with the pinned Permit2 as spender for
 * exactly ZERO: it removes whatever allowance the token gives Permit2 for this account (for
 * example one left by a failed or abandoned sell, or a larger one a wallet let the person edit).
 * There is no amount parameter: this function can only ever set zero. Calldata is built here.
 */
export async function sendTokenRevoke(
  provider: Eip1193Provider,
  tx: RevokeRequest,
): Promise<`0x${string}`> {
  if (!isEvmAddress(tx.from) || !isEvmAddress(tx.token)) throw new BuyRefusedError();
  const token = tx.token.toLowerCase();
  if (token === PINNED_PERMIT2_ADDRESS || token === PINNED_ROUTER_ADDRESS) {
    throw new BuyRefusedError();
  }
  return submitVerified(provider, {
    from: tx.from,
    to: token,
    value: BigInt(0),
    data: `${TOKEN_APPROVE_SELECTOR}${addressWord(PINNED_PERMIT2_ADDRESS)}${word(BigInt(0))}`,
    chainId: tx.chainId,
    network: tx.network,
  });
}

/**
 * Ask the wallet to send ONE on-chain Permit2 approve of the pinned router for `token` with amount
 * ZERO and expiration ZERO. Permit2 stores an expiration of 0 as the block's own timestamp, so the
 * allowance is both zero and already lapsed. No amount or expiration parameter: this function can
 * only ever revoke. No signature: Permit2's signed permits are never used.
 */
export async function sendPermit2Revoke(
  provider: Eip1193Provider,
  tx: RevokeRequest,
): Promise<`0x${string}`> {
  if (!isEvmAddress(tx.from) || !isEvmAddress(tx.token)) throw new BuyRefusedError();
  const token = tx.token.toLowerCase();
  if (token === PINNED_PERMIT2_ADDRESS || token === PINNED_ROUTER_ADDRESS) {
    throw new BuyRefusedError();
  }
  return submitVerified(provider, {
    from: tx.from,
    to: PINNED_PERMIT2_ADDRESS,
    value: BigInt(0),
    data: `${PERMIT2_APPROVE_SELECTOR}${addressWord(token)}${addressWord(PINNED_ROUTER_ADDRESS)}${word(BigInt(0))}${word(BigInt(0))}`,
    chainId: tx.chainId,
    network: tx.network,
  });
}

// ---- Bodycount: a Clanker launch and a creator-fee claim (local fork; Base with network "base")

/** A verified launch for the wallet to send (see `sendVerifiedLaunch`). */
export interface VerifiedLaunchRequest {
  from: `0x${string}`;
  /** Must be the pinned Clanker v5 factory. */
  to: string;
  /** The factory's launch fee in wei, checked on-chain by the server. */
  value: bigint;
  /** `createLaunch` calldata, lower-case hex, as the server prepared and checked it. */
  data: string;
  /** The taxes the person reviewed, whole percent. */
  buyTaxPercent: number;
  sellTaxPercent: number;
  chainId: bigint;
  network?: SendNetwork;
}

/**
 * Ask the wallet to send ONE Clanker launch. The server decoded and checked the whole call; this
 * re-checks what matters most before the wallet is touched: the pinned factory, `createLaunch`, a
 * fee within the cap, the sender as creator and creator-fee recipient, an ETH pair, the reviewed
 * taxes, a 100% creator share, and no burn, dividend or integrator share. Nothing is retried or resubmitted.
 */
export async function sendVerifiedLaunch(
  provider: Eip1193Provider,
  tx: VerifiedLaunchRequest,
): Promise<`0x${string}`> {
  if (!isEvmAddress(tx.from)) throw new BuyRefusedError();
  if (tx.to.toLowerCase() !== PINNED_FACTORY_ADDRESS) throw new BuyRefusedError();
  if (tx.value < BigInt(0) || tx.value > MAX_LAUNCH_VALUE_WEI) throw new BuyRefusedError();
  if (!BUY_DATA.test(tx.data) || !tx.data.startsWith(CREATE_LAUNCH_SELECTOR)) {
    throw new BuyRefusedError();
  }
  // Clanker's ERC-8021 attribution suffix, in its one exact shape, may follow the encoding.
  const split = splitAttribution(tx.data);
  if (
    !split ||
    split.body.length < 10 + 64 * 22 ||
    (split.body.length - 10) % 64 !== 0 ||
    tx.data.length > 80_000
  ) {
    throw new BuyRefusedError();
  }
  const pct = (n: number) => {
    if (!Number.isInteger(n) || n < 1 || n > 10) throw new BuyRefusedError();
    return word(BigInt(n) * LAUNCH_RATE_PER_PERCENT);
  };
  const zero = "0".repeat(64);
  const me = addressWord(tx.from);
  if (
    calldataWord(tx.data, LAUNCH_WORDS.tupleOffset) !== word(BigInt(32)) ||
    (calldataWord(tx.data, LAUNCH_WORDS.creator) !== me &&
      calldataWord(tx.data, LAUNCH_WORDS.creator) !== zero) ||
    calldataWord(tx.data, LAUNCH_WORDS.creatorFeeRecipient) !== me ||
    calldataWord(tx.data, LAUNCH_WORDS.quoteToken) !== zero ||
    calldataWord(tx.data, LAUNCH_WORDS.buyTaxRate) !== pct(tx.buyTaxPercent) ||
    calldataWord(tx.data, LAUNCH_WORDS.sellTaxRate) !== pct(tx.sellTaxPercent) ||
    calldataWord(tx.data, LAUNCH_WORDS.creatorShare) !==
      word(BigInt(CREATOR_SHARE_PERCENT) * LAUNCH_RATE_PER_PERCENT) ||
    calldataWord(tx.data, LAUNCH_WORDS.burnShare) !== zero ||
    calldataWord(tx.data, LAUNCH_WORDS.dividendShare) !== zero ||
    calldataWord(tx.data, LAUNCH_WORDS.integratorShare) !==
      word(BigInt(PLATFORM_FEE_SHARE_PERCENT) * LAUNCH_RATE_PER_PERCENT) ||
    calldataWord(tx.data, LAUNCH_WORDS.integratorFeeRecipient) !==
      addressWord(PLATFORM_FEE_RECIPIENT)
  ) {
    throw new BuyRefusedError();
  }
  return submitVerified(provider, {
    from: tx.from,
    to: PINNED_FACTORY_ADDRESS,
    value: tx.value,
    data: tx.data,
    chainId: tx.chainId,
    network: tx.network,
  });
}

/** A claim of the sender's own ETH creator fees (see `sendFeeClaim`). */
export interface FeeClaimRequest {
  from: `0x${string}`;
  chainId: bigint;
  network?: SendNetwork;
}

/**
 * Ask the wallet to send ONE `claimFor(from, ETH)` to the pinned Clanker v5 fee escrow. The
 * calldata is built here; the escrow always pays the recipient, which is the sender.
 */
export async function sendFeeClaim(
  provider: Eip1193Provider,
  tx: FeeClaimRequest,
): Promise<`0x${string}`> {
  if (!isEvmAddress(tx.from)) throw new BuyRefusedError();
  return submitVerified(provider, {
    from: tx.from,
    to: PINNED_FEE_ESCROW_ADDRESS,
    value: BigInt(0),
    data: `${CLAIM_FOR_SELECTOR}${addressWord(tx.from)}${"0".repeat(64)}`,
    chainId: tx.chainId,
    network: tx.network,
  });
}
