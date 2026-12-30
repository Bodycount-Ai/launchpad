"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Details,
  FlipButton,
  Fold,
  PayBox,
  PrimaryButton,
  ReceiveBox,
  SlippageSetting,
  StatusBox,
  StepList,
  TokenChip,
  TxLine,
  rateText,
  requestWalletPanel,
  secondaryButton,
  type DetailRow,
  type StepState,
} from "@/components/token/swap-ui";
import { TaxNote } from "@/components/token/tax-note";
import { SwapBalance } from "@/components/wallet/swap-balance";
import { announceBalancesChanged } from "@/components/wallet/use-balances";
import { useWallet } from "@/components/wallet/wallet-context";
import { BASE_CHAIN_ID } from "@/lib/site";
import {
  REFUSED_TEXT,
  UNSUPPORTED_TEXT,
  UNVERIFIABLE_TEXT,
  formatBpsAsPercent,
  isPreviewableAddress,
  makeExpiryAnchor,
  msUntilExpiry,
  parseEthToWei,
  parseSlippageBps,
  parseUnverifiableEnvelope,
  serverTimeMs,
  type ExpiryAnchor,
} from "@/lib/trade/quote-view";
import {
  APPROVAL_TX_STATE_TEXT,
  REVOKE_TX_STATE_TEXT,
  SELL_SEND_SLIPPAGE_DEFAULT_BPS,
  SELL_SEND_SLIPPAGE_MAX_BPS,
  SELL_TX_STATE_TEXT,
  outstandingFrom,
  parsePreparedSell,
  parseSellFlowStatus,
  revocationsNeeded,
  sentTermsDifferences,
  type CheckedApproval,
  type CheckedSell,
  type OutstandingApprovals,
  type PreparedTerms,
  type SellFlowKind,
  type TermsDifference,
} from "@/lib/trade/sell-send-view";
import { SELL_MISSING_TEXT, SELL_REFUSED_TEXT } from "@/lib/trade/sell-view";
import type { TradeQuoteRefusedReason, TradeTxObserved } from "@/lib/trade/types";
import { BuySendError } from "@/lib/wallet/controller";
import { tradeNetworkLabel } from "@/lib/wallet/fork-chain";
import { formatUnits, formatUnitsExact } from "@/lib/wallet/amount";

/** How often a sent transaction is looked up, and for how long before its outcome is unknown. */
export const SELL_STATUS_POLL_MS = 3_000;
export const SELL_STATUS_POLL_LIMIT = 40;

type Notice = { tone: "info" | "warn"; text: string } | null;

/**
 * What one wallet send of the sell flow was: the sell, one of its two exact approvals, or one of
 * the two revocations. `prepared` is what the page asked the wallet for; the status answer's own
 * account of what was sent is compared with it (`sentTermsDifferences`). `sell` is the prepared
 * sell the step belongs to (null for a revocation, which needs none).
 */
type Step = {
  kind: SellFlowKind;
  token: `0x${string}`;
  sender: `0x${string}`;
  prepared: PreparedTerms;
  sell: CheckedSell | null;
};

/** What is known to be approved for this token and account, and since when. */
type Known = { token: string; sender: string; approvals: OutstandingApprovals } | null;

type State =
  | { phase: "idle" }
  | { phase: "preparing" }
  | { phase: "ready"; sell: CheckedSell; anchor: ExpiryAnchor }
  | { phase: "confirming"; step: Step }
  | { phase: "submitted"; step: Step; hash: `0x${string}`; status: TradeTxObserved | null }
  | { phase: "confirmed"; step: Step; hash: `0x${string}`; status: TradeTxObserved }
  | { phase: "failed"; step: Step; hash: `0x${string}` }
  /**
   * The wallet may have sent it, or it was sent and its outcome could not be established. A new
   * step is blocked until the person says they have checked their wallet. Nothing is ever resent.
   */
  | { phase: "unknown"; hash: `0x${string}` | null; text: string };

const button = secondaryButton;

const STEP_NAME: Record<SellFlowKind, string> = {
  token_approval: "token approval",
  permit2_approval: "Permit2 approval",
  sell: "sell",
  token_revoke: "token approval revocation",
  permit2_revoke: "Permit2 approval revocation",
};

const textFor = (kind: SellFlowKind) =>
  kind === "sell"
    ? SELL_TX_STATE_TEXT
    : kind === "token_revoke" || kind === "permit2_revoke"
      ? REVOKE_TX_STATE_TEXT
      : APPROVAL_TX_STATE_TEXT;

/** A time of day in UTC, or plain words for one that a date cannot show (Permit2 allows up to 2^48 s). */
const utcTime = (seconds: number) => {
  const ms = seconds * 1000;
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return "a time far in the future";
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
};

/** Plain sentences for what the wallet sent differently from what was prepared. */
function differenceText(d: TermsDifference, symbol: string): string {
  if (d.field === "amount") {
    return `amount ${formatUnits(BigInt(d.sent), 18, 6)} ${symbol} instead of ${formatUnits(BigInt(d.prepared), 18, 6)} ${symbol}`;
  }
  if (d.field === "amount_in") {
    return `amount sold ${formatUnits(BigInt(d.sent), 18, 6)} ${symbol} instead of ${formatUnits(BigInt(d.prepared), 18, 6)} ${symbol}`;
  }
  if (d.field === "min_received") {
    return `minimum received ${formatUnits(BigInt(d.sent), 18, 8)} ETH instead of ${formatUnits(BigInt(d.prepared), 18, 8)} ETH`;
  }
  if (d.field === "expiration") {
    return `expiry ${d.sent === 0 ? "none" : utcTime(d.sent)} instead of ${utcTime(d.prepared)}`;
  }
  if (d.field === "deadline") {
    return `deadline ${utcTime(d.sent)} instead of ${utcTime(d.prepared)}`;
  }
  return "other transaction data";
}

function EditedWarning({
  step,
  differences,
  symbol,
}: {
  step: Step;
  differences: TermsDifference[];
  symbol: string;
}) {
  return (
    <p className="text-sm text-amber-300" role="alert">
      Your wallet sent a different {STEP_NAME[step.kind]} than this page prepared:{" "}
      {differences.map((d) => differenceText(d, symbol)).join("; ")}.{" "}
      {step.kind === "sell"
        ? "It is not the sell that was checked. Check your wallet and your balance."
        : "If it is confirmed, that amount is what is approved. You can revoke it below."}
    </p>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-xs text-zinc-400">{label}</dt>
      <dd className="text-right text-sm break-all text-zinc-100 tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * Selling for ETH (Phase 4.5b PR C). Rendered ONLY when the server prepares trades: in fork mode (a
 * local fork of Base with its own chain id, never 8453) or, when mainnet trading is enabled on the
 * server (src/server/trade/mainnet.ts), on Base itself with real tokens. Flow: the person enters an amount (token units,
 * 18 decimals) and slippage (1% by default, 3% at most); the server prepares a fresh, verified sell
 * (valid 15 seconds, deadline 60 seconds after the simulated block) and says which exact approvals
 * are still missing. Each step is one wallet request the person confirms inside the validity window:
 *   1. the token's approve of Permit2, for exactly the amount (if missing)
 *   2. Permit2's approve of the Universal Router, exactly the amount, for 30 minutes (if missing)
 *   3. the sell itself, only once the server's full simulation from this account succeeded
 * After each approval is confirmed on the chain, the person prepares again, so the sell is always
 * quoted and simulated fresh right before the wallet is asked. Nothing is unlimited, nothing is
 * signed off-chain (no Permit2 signature), nothing is retried or resent.
 *
 * Shown as the swap card (swap-ui.tsx) with the three steps listed in plain words; one main button
 * always names the next one. Editing the amount or slippage drops a prepared sell, so the button
 * can only ever send what the boxes show. Revoking sits in a folded "Manage approvals" section.
 */
export function SellPanel({
  address,
  symbol,
  tradeChainId,
}: {
  address: string;
  symbol: string;
  /** Where the server prepares trades: the local fork's chain id, or 8453 for Base mainnet. */
  tradeChainId: number;
}) {
  const { snapshot, controller } = useWallet();
  const [amount, setAmountText] = useState("");
  const [slippage, setSlippageText] = useState(String(SELL_SEND_SLIPPAGE_DEFAULT_BPS));
  const [state, setState] = useState<State>({ phase: "idle" });
  const [notice, setNotice] = useState<Notice>(null);
  const [now, setNow] = useState({ perfMs: 0, wallMs: 0 });
  const [known, setKnown] = useState<Known>(null);
  const abort = useRef<AbortController | null>(null);
  const polls = useRef(0);

  const units = parseEthToWei(amount);
  const bps = parseSlippageBps(slippage);
  const slippageOk = bps !== null && bps >= 10 && bps <= SELL_SEND_SLIPPAGE_MAX_BPS;
  const addressOk = isPreviewableAddress(address);
  const mainnet = tradeChainId === BASE_CHAIN_ID;
  const chainOk = Number.isSafeInteger(tradeChainId) && tradeChainId > 0;
  const onChain =
    snapshot.phase === "connected" &&
    snapshot.account !== null &&
    snapshot.chainId === String(tradeChainId) &&
    (snapshot.network === "base") === mainnet;
  const busy =
    state.phase === "preparing" || state.phase === "confirming" || state.phase === "submitted";
  const blocked = busy || state.phase === "unknown";

  useEffect(() => () => abort.current?.abort(), []);

  const ticking = state.phase === "ready";
  useEffect(() => {
    if (!ticking) return;
    const tick = () => setNow({ perfMs: performance.now(), wallMs: Date.now() });
    const id = setInterval(tick, 250);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, [ticking]);

  // A prepared sell is only for the account and chain it was prepared for.
  const readyStale =
    state.phase === "ready" && (!onChain || snapshot.account !== state.sell.sender);
  const view: State = readyStale ? { phase: "idle" } : state;

  // Follow a sent step by hash, read only. Never resent.
  const following = state.phase === "submitted" ? state.hash : null;
  const followingStep = state.phase === "submitted" ? state.step : null;
  useEffect(() => {
    if (following === null || followingStep === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctl = new AbortController();
    polls.current = 0;
    const text = textFor(followingStep.kind);
    const poll = async () => {
      polls.current += 1;
      const status = await fetchStatus(following, followingStep, ctl.signal);
      if (stopped) return;
      if (status?.state === "confirmed") {
        setState({ phase: "confirmed", step: followingStep, hash: following, status });
        setKnown((k) => afterConfirmed(k, followingStep, status));
        if (followingStep.kind === "sell") announceBalancesChanged();
        return;
      }
      if (status?.state === "failed") {
        setState({ phase: "failed", step: followingStep, hash: following });
        return;
      }
      if (status?.state === "mismatch") {
        setState({ phase: "unknown", hash: following, text: text.mismatch });
        return;
      }
      if (polls.current >= SELL_STATUS_POLL_LIMIT) {
        setState({
          phase: "unknown",
          hash: following,
          text: `The ${STEP_NAME[followingStep.kind]}'s outcome could not be confirmed in time. It may still be included, or it may have been dropped. Check your wallet before going on.`,
        });
        return;
      }
      if (status) {
        setState((s) => (s.phase === "submitted" && s.hash === following ? { ...s, status } : s));
      }
      timer = setTimeout(() => void poll(), SELL_STATUS_POLL_MS);
    };
    timer = setTimeout(() => void poll(), SELL_STATUS_POLL_MS);
    return () => {
      stopped = true;
      ctl.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [following, followingStep]);

  async function prepare() {
    if (!addressOk || !chainOk || units === null || !slippageOk || bps === null) return;
    if (!onChain || snapshot.account === null || blocked) return;
    const sender = snapshot.account;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setNotice(null);
    setState({ phase: "preparing" });
    try {
      const url = `/api/tokens/${address}/prepare-sell?amountIn=${units.toString()}&slippageBps=${bps}&sender=${sender}`;
      const { perfMs: sentPerfMs, wallMs: sentWallMs } = readClock();
      const res = await fetch(url, { method: "GET", signal: ctl.signal, cache: "no-store" });
      const body: unknown = await res.json().catch(() => null);
      const { perfMs: receivedPerfMs, wallMs: receivedWallMs } = readClock();
      if (res.status === 429) return fail("Too many requests. Wait a minute and try again.");
      if (res.status === 400) return fail("That amount, slippage or account was not accepted.");
      if (res.status === 404) return fail("Selling is not enabled on this server.");
      if (res.status === 503) {
        const u = parseUnverifiableEnvelope(body, address);
        return fail(
          u?.status === "unverifiable"
            ? `Not prepared: ${UNVERIFIABLE_TEXT[u.reason]}`
            : "The answer was not in the expected form.",
        );
      }
      if (res.status !== 200 || typeof body !== "object" || body === null) {
        return fail("The sell could not be prepared.");
      }
      const wrapped = body as { data?: unknown; fetchedAt?: unknown };
      const data = wrapped.data as { status?: unknown; reasons?: unknown } | undefined;
      if (data?.status === "unsupported") return fail(UNSUPPORTED_TEXT);
      if (data?.status === "refused" && Array.isArray(data.reasons)) {
        const reasons = data.reasons
          .map(String)
          .filter((r) => Object.hasOwn(SELL_REFUSED_TEXT, r) || Object.hasOwn(REFUSED_TEXT, r));
        return fail(
          reasons.length > 0
            ? `Refused by the limits: ${reasons
                .map((r) =>
                  Object.hasOwn(SELL_REFUSED_TEXT, r)
                    ? SELL_REFUSED_TEXT[r as keyof typeof SELL_REFUSED_TEXT]
                    : REFUSED_TEXT[r as TradeQuoteRefusedReason],
                )
                .join(" ")}`
            : "The sell was refused.",
        );
      }
      const sell = parsePreparedSell(wrapped.data, {
        token: address,
        amountIn: units.toString(),
        slippageBps: bps,
        sender,
        chainId: tradeChainId,
      });
      const serverFetchedMs = sell ? serverTimeMs(wrapped.fetchedAt, sell.quotedAt) : null;
      if (!sell || serverFetchedMs === null) {
        return fail("The prepared sell did not pass this page's checks, so nothing can be sent.");
      }
      const anchor = makeExpiryAnchor({
        serverFetchedMs,
        sentPerfMs,
        sentWallMs,
        receivedPerfMs,
        receivedWallMs,
      });
      setNow({ perfMs: receivedPerfMs, wallMs: receivedWallMs });
      setState({ phase: "ready", sell, anchor });
      setKnown({ token: sell.token, sender: sell.sender, approvals: outstandingFrom(sell) });
    } catch {
      if (ctl.signal.aborted) return;
      fail("The sell could not be prepared.");
    }

    function fail(text: string) {
      setState({ phase: "idle" });
      setNotice({ tone: "warn", text });
    }
  }

  /**
   * Put the balance the server read for this prepared sell into the amount field. It sends nothing
   * and keeps nothing prepared: the person prepares again, so the new amount is quoted and simulated
   * fresh like any other.
   */
  function applyFullBalance(text: string) {
    if (state.phase !== "ready" || readyStale) return;
    setAmountText(text);
    setState({ phase: "idle" });
    setNotice({
      tone: "info",
      text: "The amount is now the balance read for your account. Prepare the sell again.",
    });
  }

  /** Send the next step of the prepared sell: its first missing approval, or the sell itself. */
  async function confirm() {
    if (state.phase !== "ready" || readyStale) return;
    const { sell, anchor } = state;
    // D2: the 15-second validity is checked once more, on the server's clock, right before asking.
    const clock = readClock();
    if (msUntilExpiry(sell.expiresAt, anchor, clock.perfMs, clock.wallMs) <= 0) {
      setState({ phase: "idle" });
      setNotice({ tone: "warn", text: "The prepared sell expired. Prepare a new one." });
      return;
    }
    const approval: CheckedApproval | undefined = sell.approvals[0];
    const kind: SellFlowKind | null = approval
      ? approval.kind === "token_to_permit2"
        ? "token_approval"
        : "permit2_approval"
      : sell.transaction
        ? "sell"
        : null;
    if (kind === null) return;
    // Base mainnet only through the controller's mainnet session; the fork through the fork one.
    const session = mainnet
      ? controller.beginMainnetSell()
      : controller.beginSell(BigInt(sell.chainId));
    if (!session || session.account !== sell.sender) {
      setState({ phase: "idle" });
      setNotice({ tone: "warn", text: "Your wallet changed. Nothing was sent." });
      return;
    }
    const prepared: PreparedTerms =
      approval?.kind === "token_to_permit2"
        ? { kind: "token_approval", amount: approval.amount }
        : approval?.kind === "permit2_to_router"
          ? { kind: "permit2_approval", amount: approval.amount, expiration: approval.expiration }
          : { kind: "sell", data: sell.transaction?.data ?? "0x" };
    const step: Step = { kind, token: sell.token, sender: sell.sender, prepared, sell };
    setState({ phase: "confirming", step });
    try {
      let hash: `0x${string}`;
      if (approval?.kind === "token_to_permit2") {
        hash = await session.approveToken({ token: sell.token, amount: approval.amount });
      } else if (approval?.kind === "permit2_to_router") {
        hash = await session.approvePermit2({
          token: sell.token,
          amount: approval.amount,
          expiration: approval.expiration,
        });
      } else if (sell.transaction) {
        hash = await session.sell({
          to: sell.transaction.to,
          token: sell.token,
          data: sell.transaction.data,
        });
      } else {
        return;
      }
      setState({ phase: "submitted", step, hash, status: null });
    } catch (error) {
      const errorKind = error instanceof BuySendError ? error.kind : "unknown";
      const name = STEP_NAME[kind];
      if (errorKind === "rejected") {
        setState({ phase: "idle" });
        setNotice({
          tone: "info",
          text: `You declined the ${name} in your wallet. Nothing was sent.`,
        });
      } else if (errorKind === "aborted") {
        setState({ phase: "idle" });
        setNotice({
          tone: "warn",
          text: "Your wallet's network or account changed, or the request failed a check, before the wallet was asked. Nothing was sent.",
        });
      } else {
        setState({
          phase: "unknown",
          hash: null,
          text: `The wallet did not say whether it sent the ${name}. It may have been sent. Check your wallet's activity before going on.`,
        });
      }
    }
  }

  /**
   * Send ONE revocation (PR #33 review, M-2): the token's approve of Permit2 for zero, or Permit2's
   * approve of the router for zero with expiration zero. Same rules as every other step: the page's
   * one network only, a fresh session, the chain and account re-read right before the wallet is asked,
   * one send, never retried.
   */
  async function revoke(kind: "token_revoke" | "permit2_revoke") {
    if (!chainOk || !addressOk || blocked || !onChain || snapshot.account === null) return;
    const session = mainnet
      ? controller.beginMainnetSell()
      : controller.beginSell(BigInt(tradeChainId));
    if (!session || session.account !== snapshot.account) {
      setNotice({ tone: "warn", text: "Your wallet changed. Nothing was sent." });
      return;
    }
    const token = address as `0x${string}`;
    const step: Step = { kind, token, sender: session.account, prepared: { kind }, sell: null };
    setNotice(null);
    setState({ phase: "confirming", step });
    try {
      const hash =
        kind === "token_revoke"
          ? await session.revokeToken({ token })
          : await session.revokePermit2({ token });
      setState({ phase: "submitted", step, hash, status: null });
    } catch (error) {
      const errorKind = error instanceof BuySendError ? error.kind : "unknown";
      const name = STEP_NAME[kind];
      if (errorKind === "rejected" || errorKind === "aborted") {
        setState({ phase: "idle" });
        setNotice({
          tone: errorKind === "rejected" ? "info" : "warn",
          text:
            errorKind === "rejected"
              ? `You declined the ${name} in your wallet. Nothing was sent.`
              : "Your wallet's network or account changed, or the request failed a check, before the wallet was asked. Nothing was sent.",
        });
      } else {
        setState({
          phase: "unknown",
          hash: null,
          text: `The wallet did not say whether it sent the ${name}. It may have been sent. Check your wallet's activity before going on.`,
        });
      }
    }
  }

  const knownHere =
    known !== null && known.token === address && known.sender === snapshot.account
      ? known.approvals
      : null;

  // A changed amount or slippage drops a prepared sell: it was checked for the old values.
  const setAmount = (v: string) => {
    setAmountText(v);
    if (state.phase === "ready") setState({ phase: "idle" });
  };
  const setSlippage = (v: string) => {
    setSlippageText(v);
    if (state.phase === "ready") setState({ phase: "idle" });
  };

  const remainingMs =
    view.phase === "ready"
      ? msUntilExpiry(view.sell.expiresAt, view.anchor, now.perfMs, now.wallMs)
      : 0;
  const live = view.phase === "ready" && remainingMs > 0 ? view.sell : null;
  const shownSell =
    live ?? (view.phase === "confirming" || view.phase === "submitted" ? view.step.sell : null);
  const measured =
    view.phase === "confirmed" &&
    view.step.kind === "sell" &&
    view.status.ethReceived?.status === "measured"
      ? formatUnits(BigInt(view.status.ethReceived.wei), 18, 8)
      : null;
  const next = live?.approvals[0];
  const short = live ? live.readiness.missing.includes("token_balance") : false;
  const approvalDone =
    view.phase === "confirmed" &&
    (view.step.kind === "token_approval" || view.step.kind === "permit2_approval");

  // The one main button: what the person can do next, in order.
  type Primary = {
    label: string;
    act?: "connect" | "switch" | "confirm";
    submit?: boolean;
    busy?: boolean;
  };
  const primary: Primary =
    !chainOk || !addressOk
      ? { label: "Selling is not available" }
      : view.phase === "unknown"
        ? { label: "Check your wallet first" }
        : view.phase === "confirming"
          ? { label: `Confirm the ${STEP_NAME[view.step.kind]} in your wallet…`, busy: true }
          : view.phase === "submitted"
            ? { label: "Waiting for the network…", busy: true }
            : snapshot.phase === "connecting"
              ? { label: "Connecting…", busy: true }
              : snapshot.phase !== "connected"
                ? { label: "Connect wallet", act: "connect" }
                : !onChain
                  ? mainnet
                    ? snapshot.switching
                      ? { label: "Switch in your wallet…", busy: true }
                      : { label: "Switch to Base", act: "switch" }
                    : { label: `Switch your wallet to chain ${tradeChainId}` }
                  : units === null
                    ? { label: "Enter an amount" }
                    : !slippageOk
                      ? { label: "Check slippage" }
                      : view.phase === "preparing"
                        ? { label: "Getting a checked quote…", busy: true }
                        : live
                          ? short
                            ? { label: `Not enough ${symbol}` }
                            : next
                              ? next.kind === "token_to_permit2"
                                ? {
                                    label: `Step 1: Approve ${formatUnits(next.amount, 18, 6)} ${symbol}`,
                                    act: "confirm",
                                  }
                                : {
                                    label: "Step 2: Allow the swap router",
                                    act: "confirm",
                                  }
                              : live.transaction
                                ? { label: `Swap ${symbol} for ETH`, act: "confirm" }
                                : { label: "Nothing to send" }
                          : approvalDone
                            ? { label: "Continue to the next step", submit: true }
                            : { label: "Review sell", submit: true };

  // Where the three steps stand, from what this page last saw. Nothing here is read from the chain.
  const stepStates = stepStatesFor(view, live, short, units);
  const amountText = shownSell
    ? `${formatUnits(shownSell.amountIn, 18, 6)} ${symbol}`
    : units !== null
      ? `${formatUnits(units, 18, 6)} ${symbol}`
      : `the ${symbol} you sell`;
  const steps = [
    {
      title: `Approve ${symbol} for Permit2`,
      detail: `Lets Permit2, Uniswap's approval contract, move exactly ${amountText} from your wallet. Nothing more, and only once.`,
      state: stepStates[0],
    },
    {
      title: "Allow the swap router",
      detail: `Lets the Uniswap router take those ${amountText} through Permit2, for 30 minutes. This is an on-chain approval, not a signature.`,
      state: stepStates[1],
    },
    {
      title: `Swap ${symbol} for ETH`,
      detail: shownSell
        ? `Sells exactly ${amountText}. You get at least ${formatUnits(shownSell.minReceived, 18, 8)} ETH, or the swap is cancelled.`
        : `Sells exactly ${amountText} for at least the minimum shown, or the swap is cancelled.`,
      state: stepStates[2],
    },
  ];

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void prepare();
  };
  const onPrimary = () => {
    if (primary.act === "connect") requestWalletPanel();
    else if (primary.act === "switch") void controller.switchToBase();
    else if (primary.act === "confirm") void confirm();
  };

  return (
    <section aria-labelledby="sell-send-heading" className="space-y-3">
      <h3 id="sell-send-heading" className="sr-only">
        {mainnet ? "Sell for ETH on Base" : "Sell for ETH (local fork test)"}
      </h3>
      {!mainnet ? (
        <p className="rounded-lg border border-amber-700/60 bg-amber-950/40 p-3 text-xs text-amber-200">
          This server is in fork-test mode. A sell and its approvals are sent by your wallet to a
          local fork of Base with chain id {tradeChainId}, not to Base itself. Use a test account
          only. Every approval is for exactly the amount you sell, never unlimited, and the Permit2
          approval lapses after 30 minutes. This app signs no messages.
        </p>
      ) : null}
      <form className="space-y-3" onSubmit={onSubmit}>
        <div>
          <PayBox
            caption="You sell"
            label={`${symbol} to sell`}
            placeholder="0"
            value={amount}
            onChange={setAmount}
            disabled={blocked}
            invalid={amount !== "" && units === null}
            chip={<TokenChip symbol={symbol} address={address} />}
            footer={
              <SwapBalance token={address} symbol={symbol} onMax={setAmount} disabled={blocked} />
            }
          />
          <FlipButton to="buy" symbol={symbol} />
          <ReceiveBox
            caption={measured !== null ? "You received" : "You receive (estimated)"}
            amount={measured ?? (shownSell ? formatUnits(shownSell.expectedOut, 18, 8) : null)}
            chip={<TokenChip symbol="ETH" />}
            footer={
              shownSell
                ? `At least ${formatUnits(shownSell.minReceived, 18, 8)} ETH, or the swap is cancelled`
                : measured !== null
                  ? "Measured from your balance on the chain."
                  : "Review the sell to get a checked quote."
            }
          />
        </div>
        <SlippageSetting
          value={slippage}
          onChange={setSlippage}
          minBps={10}
          maxBps={SELL_SEND_SLIPPAGE_MAX_BPS}
          disabled={blocked}
        />
        {amount !== "" && units === null ? (
          <p className="text-xs text-amber-300">Enter a positive token amount.</p>
        ) : null}
        <PrimaryButton
          type={primary.submit ? "submit" : "button"}
          onClick={onPrimary}
          disabled={!primary.act && !primary.submit}
          busy={primary.busy}
        >
          {primary.label}
        </PrimaryButton>
      </form>
      <div aria-live="polite" className="space-y-3">
        {notice ? (
          <StatusBox tone={notice.tone === "warn" ? "warn" : "info"} title={notice.text} />
        ) : null}
        {readyStale ? (
          <p className="text-sm text-amber-300" role="status">
            Your wallet changed, so the prepared sell cannot be used. Prepare a new one.
          </p>
        ) : null}
        <Body
          state={view}
          symbol={symbol}
          remainingMs={remainingMs}
          onUseBalance={applyFullBalance}
        />
        {state.phase === "unknown" ? (
          <button
            type="button"
            className={button}
            onClick={() => {
              setState({ phase: "idle" });
              setNotice(null);
            }}
          >
            I checked my wallet: allow a new step
          </button>
        ) : null}
      </div>
      <div className="space-y-2">
        <p className="text-xs text-zinc-400">
          Selling takes up to three confirmations in your wallet. Steps already done are skipped.
        </p>
        <StepList steps={steps} />
      </div>
      {chainOk && addressOk && onChain ? (
        <Fold summary="Manage approvals (revoke)">
          <Revocations
            known={knownHere}
            symbol={symbol}
            disabled={blocked}
            onRevoke={(kind) => void revoke(kind)}
          />
        </Fold>
      ) : null}
    </section>
  );
}

/**
 * What a confirmed step changes in what is known to be approved. An approval or a revocation sets
 * the value its status answer says it set (not the prepared one: a wallet may have edited it). A
 * sell uses approvals up, by an amount this page does not re-read, so afterwards nothing is known.
 */
function afterConfirmed(k: Known, step: Step, status: TradeTxObserved): Known {
  if (step.kind === "sell") return null;
  const approved = status.approved;
  if (k === null || k.token !== step.token || k.sender !== step.sender || !approved) return k;
  const a = k.approvals;
  if (step.kind === "token_approval" || step.kind === "token_revoke") {
    return { ...k, approvals: { ...a, tokenToPermit2: BigInt(approved.amount) } };
  }
  return {
    ...k,
    approvals: {
      ...a,
      permit2ToRouter: { amount: BigInt(approved.amount), expiration: approved.expiration ?? 0 },
    },
  };
}

/**
 * Revoking what a failed, abandoned or edited sell left approved (PR #33 review, M-2). Both steps
 * set an approval to exactly zero and nothing else. Shown whenever the wallet is on the page's network,
 * with what the last check showed, or, when nothing was checked since the last step, both.
 */
function Revocations({
  known,
  symbol,
  disabled,
  onRevoke,
}: {
  known: OutstandingApprovals | null;
  symbol: string;
  disabled: boolean;
  onRevoke: (kind: "token_revoke" | "permit2_revoke") => void;
}) {
  const needed = known ? revocationsNeeded(known) : (["token_revoke", "permit2_revoke"] as const);
  return (
    <div className="border-ink-800 bg-ink-900/60 space-y-2 rounded-xl border p-3">
      <h3 className="text-xs font-medium text-zinc-300">Revoke sell approvals</h3>
      {known ? (
        <dl className="divide-ink-800 max-w-md divide-y">
          <Row
            label="Token approval to Permit2 (never expires)"
            value={`${formatUnits(known.tokenToPermit2, 18, 6)} ${symbol}`}
          />
          <Row
            label="Permit2 approval to the router"
            value={
              known.permit2ToRouter.amount === BigInt(0)
                ? "none"
                : `${formatUnits(known.permit2ToRouter.amount, 18, 6)} ${symbol} until ${utcTime(known.permit2ToRouter.expiration)}${known.permit2ToRouter.expiration < known.asOf ? " (lapsed)" : ""}`
            }
          />
        </dl>
      ) : (
        <p className="text-xs text-zinc-400">
          Not checked since your last step. A sell that went through as prepared uses up both exact
          approvals. Prepare a sell to read them again, or revoke both now.
        </p>
      )}
      {needed.length === 0 ? (
        <p className="text-xs text-zinc-400">
          Nothing to revoke for this token, as of the last check.
        </p>
      ) : (
        <>
          <p className="text-xs text-zinc-400">
            Each revocation is one transaction from your wallet that sets an approval back to zero.
            Revoke the token approval first: without it, Permit2 cannot move your tokens.
          </p>
          <div className="flex flex-wrap gap-3">
            {needed.includes("token_revoke") ? (
              <button
                type="button"
                className={button}
                disabled={disabled}
                onClick={() => onRevoke("token_revoke")}
              >
                Revoke token approval in wallet
              </button>
            ) : null}
            {needed.includes("permit2_revoke") ? (
              <button
                type="button"
                className={button}
                disabled={disabled}
                onClick={() => onRevoke("permit2_revoke")}
              >
                Revoke Permit2 approval in wallet
              </button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

/** One poll of the read-only status route. Null when the answer is not usable this time. */
async function fetchStatus(
  hash: `0x${string}`,
  step: Step,
  signal: AbortSignal,
): Promise<TradeTxObserved | null> {
  try {
    const { sender, token } = step;
    const url = `/api/tx/${hash}?account=${sender}&token=${token}&kind=${step.kind}`;
    const res = await fetch(url, { method: "GET", signal, cache: "no-store" });
    if (res.status !== 200) return null;
    const body: unknown = await res.json();
    const data =
      typeof body === "object" && body !== null ? (body as { data?: unknown }).data : null;
    return parseSellFlowStatus(data, { hash, account: sender, token, kind: step.kind });
  } catch {
    return null;
  }
}

/** This computer's clocks, read in event handlers only (the same two reads as before). */
function readClock(): { perfMs: number; wallMs: number } {
  return { perfMs: performance.now(), wallMs: Date.now() };
}

/**
 * Where the three sell steps stand, from what this page last saw (display only: nothing here is
 * read from the chain or decides what is sent).
 */
/** Whether the amount in the box is still exactly the amount of the sell this step was for. */
function sameAmount(step: Step, units: bigint | null): boolean {
  return step.sell !== null && units !== null && step.sell.amountIn === units;
}

function stepStatesFor(
  view: State,
  live: CheckedSell | null,
  short: boolean,
  units: bigint | null,
): [StepState, StepState, StepState] {
  if (live && !short) {
    const tokenMissing = live.approvals.some((a) => a.kind === "token_to_permit2");
    const permitMissing = live.approvals.some((a) => a.kind === "permit2_to_router");
    return [
      tokenMissing ? "current" : "done",
      permitMissing ? (tokenMissing ? "todo" : "current") : "done",
      tokenMissing || permitMissing ? "todo" : "current",
    ];
  }
  if (view.phase === "confirming" || view.phase === "submitted" || view.phase === "confirmed") {
    // After a step confirmed, an edited amount was never approved: the old ticks no longer apply.
    if (view.phase === "confirmed" && !sameAmount(view.step, units))
      return ["todo", "todo", "todo"];
    const k = view.step.kind;
    // A confirmed step counts as done only when it is exactly what this page prepared (M-1).
    const doneNow =
      view.phase === "confirmed" &&
      sentTermsDifferences(view.step.prepared, view.status)?.length === 0;
    if (k === "token_approval") {
      return doneNow ? ["done", "current", "todo"] : ["current", "todo", "todo"];
    }
    if (k === "permit2_approval") {
      return doneNow ? ["done", "done", "current"] : ["done", "current", "todo"];
    }
    if (k === "sell") return ["done", "done", doneNow ? "done" : "current"];
  }
  return ["todo", "todo", "todo"];
}

function Body({
  state,
  symbol,
  remainingMs,
  onUseBalance,
}: {
  state: State;
  symbol: string;
  remainingMs: number;
  onUseBalance: (amount: string) => void;
}) {
  if (state.phase === "ready") {
    if (remainingMs <= 0) {
      return (
        <p className="text-sm text-amber-300" role="status">
          The prepared sell expired and was removed. Prepare a new one.
        </p>
      );
    }
    const remaining = Math.ceil(remainingMs / 1000);
    const { sell } = state;
    const next = sell.approvals[0];
    const short = sell.readiness.missing.includes("token_balance");
    const fullBalance = short ? fullBalanceText(sell) : null;
    return (
      <div className="space-y-2">
        {short ? (
          <StatusBox tone="warn" title={SELL_MISSING_TEXT.token_balance}>
            {fullBalance ? (
              <button type="button" className={button} onClick={() => onUseBalance(fullBalance)}>
                Use full balance ({formatUnits(BigInt(sell.readiness.balance), 18, 6)} {symbol})
              </button>
            ) : null}
          </StatusBox>
        ) : next ? (
          <StatusBox
            tone="info"
            title={
              next.kind === "token_to_permit2"
                ? `Step 1 of ${sell.approvals.length + 1}: approve Permit2 to move exactly ${formatUnits(next.amount, 18, 6)} ${symbol}.`
                : `Step ${3 - sell.approvals.length} of 3: allow the Universal Router to use exactly ${formatUnits(next.amount, 18, 6)} ${symbol} through Permit2, until ${new Date(next.expiration * 1000).toISOString().slice(11, 16)} UTC.`
            }
          >
            This is an approval, not the sale: no tokens move yet. After it is confirmed, press
            Continue for a fresh quote and the next step.
          </StatusBox>
        ) : (
          <StatusBox tone="success" title="Ready to swap">
            Every approval is in place and the exact sell was simulated from your account at the
            same block. It succeeded.
          </StatusBox>
        )}
        <Summary sell={sell} symbol={symbol} />
        <p className="text-xs text-zinc-400" role="status">
          Can be used for about {remaining} more second{remaining === 1 ? "" : "s"}. A sell is
          rejected by the router after its deadline, 60 seconds after the block it was checked at.
          Gas is not included.
        </p>
      </div>
    );
  }
  if (state.phase === "confirming") {
    return (
      <div className="space-y-2">
        <StatusBox tone="pending" title={`Waiting for your wallet (${STEP_NAME[state.step.kind]})`}>
          Check the network, the contract and the amount there before you confirm.
        </StatusBox>
        {state.step.sell ? <Summary sell={state.step.sell} symbol={symbol} /> : null}
      </div>
    );
  }
  if (state.phase === "submitted") {
    const differences = state.status
      ? sentTermsDifferences(state.step.prepared, state.status)
      : null;
    return (
      <div className="space-y-2">
        <StatusBox
          tone="pending"
          title={
            state.status
              ? textFor(state.step.kind)[state.status.state]
              : "Sent by your wallet. Looking it up."
          }
        />
        {differences && differences.length > 0 ? (
          <EditedWarning step={state.step} differences={differences} symbol={symbol} />
        ) : null}
        <TxLine hash={state.hash} />
      </div>
    );
  }
  if (state.phase === "confirmed") {
    const differences = sentTermsDifferences(state.step.prepared, state.status);
    // Only "exactly as prepared" earns the plain confirmation (PR #33 review, M-1).
    const edited = differences === null || differences.length > 0;
    if (state.step.kind === "token_revoke" || state.step.kind === "permit2_revoke") {
      return (
        <div className="space-y-2">
          <StatusBox tone="success" title={REVOKE_TX_STATE_TEXT.confirmed} />
          <TxLine hash={state.hash} block={state.status.blockNumber} />
        </div>
      );
    }
    if (state.step.kind !== "sell") {
      return (
        <div className="space-y-2">
          {edited ? (
            <>
              <StatusBox tone="warn" title="Confirmed on the chain, but not as prepared." />
              <EditedWarning step={state.step} differences={differences ?? []} symbol={symbol} />
            </>
          ) : (
            <StatusBox
              tone="success"
              title={`${APPROVAL_TX_STATE_TEXT.confirmed} Prepare the sell again for a fresh quote and the next step.`}
            >
              Press Continue to the next step above.
            </StatusBox>
          )}
          <TxLine hash={state.hash} block={state.status.blockNumber} />
        </div>
      );
    }
    const eth = state.status.ethReceived;
    return (
      <div className="space-y-2">
        <StatusBox
          tone={edited ? "warn" : "success"}
          title={`${
            edited
              ? "Confirmed on the chain: tokens left your account, but it was not the sell this page prepared."
              : SELL_TX_STATE_TEXT.confirmed
          } You sold ${formatUnits(BigInt(state.status.tokensSent ?? "0"), 18, 6)} ${symbol}.`}
        >
          {eth?.status === "measured" ? (
            <p>
              ETH received: {formatUnits(BigInt(eth.wei), 18, 8)} ETH, measured from your balance
              {eth.l1FeeKnown
                ? " and the fee you paid."
                : " and the execution fee you paid. This network reported no L1 data fee, so the real figure may be slightly higher."}
            </p>
          ) : (
            <p className="text-amber-300">
              The ETH received could not be measured
              {eth?.status === "unavailable" && eth.reason === "other_transactions_in_block"
                ? " because your account sent other transactions in the same block"
                : ""}
              . Check your wallet&apos;s balance.
            </p>
          )}
        </StatusBox>
        {edited && differences ? (
          <EditedWarning step={state.step} differences={differences} symbol={symbol} />
        ) : null}
        <p className="font-mono text-xs break-all text-zinc-400">
          Transaction {state.hash}, block {state.status.blockNumber ?? "unknown"}.
          {state.step.sell && !edited
            ? ` The minimum you were guaranteed was ${formatUnits(state.step.sell.minReceived, 18, 8)} ETH.`
            : ""}
        </p>
      </div>
    );
  }
  if (state.phase === "failed") {
    return (
      <div className="space-y-2">
        <StatusBox tone="error" title={textFor(state.step.kind).failed} />
        <TxLine hash={state.hash} />
      </div>
    );
  }
  if (state.phase === "unknown") {
    return (
      <div className="space-y-2">
        <StatusBox tone="warn" title={`Outcome unknown. ${state.text}`} />
        {state.hash ? <TxLine hash={state.hash} /> : null}
      </div>
    );
  }
  return null;
}

function Summary({ sell, symbol }: { sell: CheckedSell; symbol: string }) {
  const f = sell.fees;
  const rate = rateText(sell.amountIn, sell.expectedOut, symbol, "ETH", 12);
  const rows: DetailRow[] = [
    { label: "You sell", value: `${formatUnits(sell.amountIn, 18, 6)} ${symbol}` },
    {
      label: "You hold (read at that block)",
      value: `${formatUnits(BigInt(sell.readiness.balance), 18, 6)} ${symbol}`,
    },
    { label: "Expected to receive", value: `${formatUnits(sell.expectedOut, 18, 8)} ETH` },
    {
      label: `Minimum received (${sell.slippageBps} bps slippage)`,
      value: `${formatUnits(sell.minReceived, 18, 8)} ETH`,
    },
    ...(rate ? [{ label: "Rate (after tax)", value: rate }] : []),
    { label: "Price impact (after tax)", value: "Unavailable for sells" },
    { label: "Effective sell tax now", value: formatBpsAsPercent(f.combinedBps) },
    ...(f.surchargeBps > 0
      ? [{ label: "of which launch surcharge", value: formatBpsAsPercent(f.surchargeBps) }]
      : []),
    {
      label: "Total shortfall vs spot price",
      value: formatBpsAsPercent(sell.totalShortfallBps),
      tone: sell.warnings.includes("shortfall_above_warning") ? ("warn" as const) : undefined,
    },
    { label: "Network", value: tradeNetworkLabel(sell.chainId) },
    { label: "ETH goes to", value: sell.sender },
  ];
  return (
    <>
      {sell.warnings.includes("shortfall_above_warning") ? (
        <p className="text-sm text-amber-300">
          This sell gets noticeably less than the spot value.
        </p>
      ) : null}
      <Details rows={rows} label="Sell details" />
      <TaxNote />
    </>
  );
}

/**
 * The read balance as an exact amount for the input, offered only when the server said the
 * balance is short, the balance is non-zero and below the amount asked, and the text parses back
 * to exactly the same number. Otherwise null (no button).
 */
function fullBalanceText(sell: CheckedSell): string | null {
  const balance = BigInt(sell.readiness.balance);
  if (balance <= BigInt(0) || balance >= sell.amountIn) return null;
  const text = formatUnitsExact(balance, 18);
  return parseEthToWei(text) === balance ? text : null;
}
