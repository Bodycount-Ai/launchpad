"use client";

import { useEffect, useRef, useState } from "react";
import {
  Details,
  FlipButton,
  PayBox,
  PrimaryButton,
  ReceiveBox,
  SlippageSetting,
  StatusBox,
  TokenChip,
  TxLine,
  rateText,
  requestWalletPanel,
  secondaryButton,
  type DetailRow,
} from "@/components/token/swap-ui";
import { TaxNote } from "@/components/token/tax-note";
import { SwapBalance } from "@/components/wallet/swap-balance";
import { announceBalancesChanged } from "@/components/wallet/use-balances";
import { useWallet } from "@/components/wallet/wallet-context";
import { BASE_CHAIN_ID } from "@/lib/site";
import {
  BUY_SLIPPAGE_DEFAULT_BPS,
  BUY_SLIPPAGE_MAX_BPS,
  TX_STATE_TEXT,
  parsePreparedBuy,
  parseTxStatus,
  type CheckedBuy,
} from "@/lib/trade/buy-view";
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
import type { TradeQuoteRefusedReason, TradeTxObserved } from "@/lib/trade/types";
import { BuySendError } from "@/lib/wallet/controller";
import { tradeNetworkLabel } from "@/lib/wallet/fork-chain";
import { formatUnits } from "@/lib/wallet/amount";

/** How often a sent buy is looked up, and for how long before its outcome is called unknown. */
export const STATUS_POLL_MS = 3_000;
export const STATUS_POLL_LIMIT = 40;

type Notice = { tone: "info" | "warn"; text: string } | null;

type State =
  | { phase: "idle" }
  | { phase: "preparing" }
  | { phase: "ready"; buy: CheckedBuy; anchor: ExpiryAnchor }
  | { phase: "confirming"; buy: CheckedBuy }
  | { phase: "submitted"; buy: CheckedBuy; hash: `0x${string}`; status: TradeTxObserved | null }
  | { phase: "confirmed"; buy: CheckedBuy; hash: `0x${string}`; status: TradeTxObserved }
  | { phase: "failed"; buy: CheckedBuy; hash: `0x${string}` }
  /**
   * The wallet may have sent it, or it was sent and its outcome could not be established. A new
   * buy is blocked until the person says they have checked their wallet. Nothing is ever resent.
   */
  | { phase: "unknown"; hash: `0x${string}` | null; text: string };

/**
 * The first buy (Phase 4.5b PR A). Rendered ONLY when the server prepares trades: in fork mode (a
 * local fork of Base with its own chain id, never 8453) or, when mainnet trading is enabled on the
 * server (src/server/trade/mainnet.ts), on Base itself with real ETH. Flow: the person enters an amount and slippage (1% by
 * default, 3% at most), the server prepares a fresh, verified and simulated buy (valid 15 seconds,
 * deadline 60 seconds after the simulated block), this panel checks it again, and only when the
 * person presses "Confirm in wallet" inside the validity window is the wallet asked, after the
 * wallet's chain and account have been read again. The panel then follows the transaction by hash.
 * It never retries, never resends, signs nothing itself, and approves nothing.
 *
 * Shown as the swap card (swap-ui.tsx): one main button walks the person through connecting,
 * switching to Base, entering an amount, reviewing (prepare) and swapping (confirm). Editing the
 * amount or slippage drops a prepared buy, so the button can only ever send what the boxes show.
 */
/** One-tap amounts. They only fill the box: nothing is reviewed or sent until the person asks. */
export const BUY_PRESETS = ["0.01", "0.05", "0.1"] as const;

export function BuyPanel({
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
  const [eth, setEthText] = useState("");
  const [slippage, setSlippageText] = useState(String(BUY_SLIPPAGE_DEFAULT_BPS));
  const [state, setState] = useState<State>({ phase: "idle" });
  const [notice, setNotice] = useState<Notice>(null);
  const [now, setNow] = useState({ perfMs: 0, wallMs: 0 });
  const abort = useRef<AbortController | null>(null);
  const polls = useRef(0);

  const wei = parseEthToWei(eth);
  const bps = parseSlippageBps(slippage);
  const slippageOk = bps !== null && bps >= 10 && bps <= BUY_SLIPPAGE_MAX_BPS;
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

  // The countdown while a prepared buy waits for the person.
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

  // A prepared buy is only for the account and chain it was prepared for. Derived, not an effect:
  // the moment the wallet differs, the prepared buy is not shown and cannot be confirmed.
  const readyStale = state.phase === "ready" && (!onChain || snapshot.account !== state.buy.sender);
  const view: State = readyStale ? { phase: "idle" } : state;

  // Follow a sent buy by hash, read only. Never resent.
  const following = state.phase === "submitted" ? state.hash : null;
  const followingBuy = state.phase === "submitted" ? state.buy : null;
  useEffect(() => {
    if (following === null || followingBuy === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctl = new AbortController();
    polls.current = 0;
    const poll = async () => {
      polls.current += 1;
      const status = await fetchStatus(following, followingBuy, ctl.signal);
      if (stopped) return;
      if (status?.state === "confirmed") {
        setState({ phase: "confirmed", buy: followingBuy, hash: following, status });
        announceBalancesChanged();
        return;
      }
      if (status?.state === "failed") {
        setState({ phase: "failed", buy: followingBuy, hash: following });
        return;
      }
      if (status?.state === "mismatch") {
        setState({ phase: "unknown", hash: following, text: TX_STATE_TEXT.mismatch });
        return;
      }
      if (polls.current >= STATUS_POLL_LIMIT) {
        setState({
          phase: "unknown",
          hash: following,
          text: "Its outcome could not be confirmed in time. It may still be included, or it may have been dropped. Check your wallet before buying again.",
        });
        return;
      }
      if (status) {
        setState((s) => (s.phase === "submitted" && s.hash === following ? { ...s, status } : s));
      }
      timer = setTimeout(() => void poll(), STATUS_POLL_MS);
    };
    timer = setTimeout(() => void poll(), STATUS_POLL_MS);
    return () => {
      stopped = true;
      ctl.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [following, followingBuy]);

  async function prepare() {
    if (!addressOk || !chainOk || wei === null || !slippageOk || bps === null) return;
    if (!onChain || snapshot.account === null || blocked) return;
    const sender = snapshot.account;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setNotice(null);
    setState({ phase: "preparing" });
    try {
      const url = `/api/tokens/${address}/prepare-buy?amountIn=${wei.toString()}&slippageBps=${bps}&sender=${sender}`;
      const sentPerfMs = performance.now();
      const sentWallMs = Date.now();
      const res = await fetch(url, { method: "GET", signal: ctl.signal, cache: "no-store" });
      const body: unknown = await res.json().catch(() => null);
      const receivedPerfMs = performance.now();
      const receivedWallMs = Date.now();
      if (res.status === 429) return fail("Too many requests. Wait a minute and try again.");
      if (res.status === 400) return fail("That amount, slippage or account was not accepted.");
      if (res.status === 404) return fail("Buying is not enabled on this server.");
      if (res.status === 503) {
        const u = parseUnverifiableEnvelope(body, address);
        return fail(
          u?.status === "unverifiable"
            ? `Not prepared: ${UNVERIFIABLE_TEXT[u.reason]}`
            : "The answer was not in the expected form.",
        );
      }
      if (res.status !== 200 || typeof body !== "object" || body === null) {
        return fail("The buy could not be prepared.");
      }
      const wrapped = body as { data?: unknown; fetchedAt?: unknown };
      const data = wrapped.data as { status?: unknown; reasons?: unknown } | undefined;
      if (data?.status === "unsupported") return fail(UNSUPPORTED_TEXT);
      if (data?.status === "refused" && Array.isArray(data.reasons)) {
        const reasons = data.reasons.filter((r): r is TradeQuoteRefusedReason =>
          Object.hasOwn(REFUSED_TEXT, String(r)),
        );
        return fail(
          reasons.length > 0
            ? `Refused by the limits: ${reasons.map((r) => REFUSED_TEXT[r]).join(" ")}`
            : "The buy was refused.",
        );
      }
      const buy = parsePreparedBuy(wrapped.data, {
        token: address,
        amountIn: wei.toString(),
        slippageBps: bps,
        sender,
        chainId: tradeChainId,
      });
      const serverFetchedMs = buy ? serverTimeMs(wrapped.fetchedAt, buy.quotedAt) : null;
      if (!buy || serverFetchedMs === null) {
        return fail("The prepared buy did not pass this page's checks, so it cannot be sent.");
      }
      const anchor = makeExpiryAnchor({
        serverFetchedMs,
        sentPerfMs,
        sentWallMs,
        receivedPerfMs,
        receivedWallMs,
      });
      setNow({ perfMs: receivedPerfMs, wallMs: receivedWallMs });
      setState({ phase: "ready", buy, anchor });
    } catch {
      if (ctl.signal.aborted) return;
      fail("The buy could not be prepared.");
    }

    function fail(text: string) {
      setState({ phase: "idle" });
      setNotice({ tone: "warn", text });
    }
  }

  async function confirm() {
    if (state.phase !== "ready" || readyStale) return;
    const { buy, anchor } = state;
    // D2: the 15-second validity is checked once more, on the server's clock, right before asking.
    if (msUntilExpiry(buy.expiresAt, anchor, performance.now(), Date.now()) <= 0) {
      setState({ phase: "idle" });
      setNotice({ tone: "warn", text: "The prepared buy expired. Prepare a new one." });
      return;
    }
    // Base mainnet only through the controller's mainnet session; the fork through the fork one.
    const session = mainnet
      ? controller.beginMainnetBuy()
      : controller.beginBuy(BigInt(buy.chainId));
    if (!session || session.account !== buy.sender) {
      setState({ phase: "idle" });
      setNotice({ tone: "warn", text: "Your wallet changed. Nothing was sent." });
      return;
    }
    setState({ phase: "confirming", buy });
    try {
      const hash = await session.send(buy.transaction);
      setState({ phase: "submitted", buy, hash, status: null });
    } catch (error) {
      const kind = error instanceof BuySendError ? error.kind : "unknown";
      if (kind === "rejected") {
        setState({ phase: "idle" });
        setNotice({ tone: "info", text: "You declined the buy in your wallet. Nothing was sent." });
      } else if (kind === "aborted") {
        setState({ phase: "idle" });
        setNotice({
          tone: "warn",
          text: "Your wallet's network or account changed before it was asked. Nothing was sent.",
        });
      } else {
        setState({
          phase: "unknown",
          hash: null,
          text: "The wallet did not say whether it sent the buy. It may have been sent. Check your wallet's activity before buying again.",
        });
      }
    }
  }

  // A changed amount or slippage drops a prepared buy: it was checked for the old values.
  const setEth = (v: string) => {
    setEthText(v);
    if (state.phase === "ready") setState({ phase: "idle" });
  };
  const setSlippage = (v: string) => {
    setSlippageText(v);
    if (state.phase === "ready") setState({ phase: "idle" });
  };

  const remainingMs =
    view.phase === "ready"
      ? msUntilExpiry(view.buy.expiresAt, view.anchor, now.perfMs, now.wallMs)
      : 0;
  const shownBuy =
    (view.phase === "ready" && remainingMs > 0) ||
    view.phase === "confirming" ||
    view.phase === "submitted"
      ? view.buy
      : null;
  const received =
    view.phase === "confirmed" ? formatUnits(BigInt(view.status.received), 18, 6) : null;

  // The one main button: what the person can do next, in order.
  type Primary = {
    label: string;
    act?: "connect" | "switch" | "confirm";
    submit?: boolean;
    busy?: boolean;
  };
  const primary: Primary =
    !chainOk || !addressOk
      ? { label: "Buying is not available" }
      : view.phase === "unknown"
        ? { label: "Check your wallet first" }
        : view.phase === "confirming"
          ? { label: "Confirm in your wallet…", busy: true }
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
                  : wei === null
                    ? { label: "Enter an amount" }
                    : !slippageOk
                      ? { label: "Check slippage" }
                      : view.phase === "preparing"
                        ? { label: "Getting a checked quote…", busy: true }
                        : view.phase === "ready" && remainingMs > 0
                          ? { label: `Swap ETH for ${symbol}`, act: "confirm" }
                          : { label: "Review buy", submit: true };

  const onPrimary = () => {
    if (primary.act === "connect") requestWalletPanel();
    else if (primary.act === "switch") void controller.switchToBase();
    else if (primary.act === "confirm") void confirm();
  };

  return (
    <section aria-labelledby="buy-heading" className="space-y-3">
      <h3 id="buy-heading" className="sr-only">
        {mainnet ? "Buy on Base" : "Buy (local fork test)"}
      </h3>
      {!mainnet ? (
        <p className="rounded-lg border border-amber-700/60 bg-amber-950/40 p-3 text-xs text-amber-200">
          This server is in fork-test mode. A buy is sent by your wallet to a local fork of Base
          with chain id {tradeChainId}, not to Base itself. Use a test account only. This app adds
          no networks, approves nothing and signs nothing itself.
        </p>
      ) : null}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void prepare();
        }}
      >
        <div>
          <PayBox
            caption="You pay"
            label="ETH to spend"
            placeholder="0"
            value={eth}
            onChange={setEth}
            disabled={blocked}
            invalid={eth !== "" && wei === null}
            chip={<TokenChip symbol="ETH" />}
            footer={<SwapBalance token={null} symbol="ETH" />}
          />
          <div className="mt-2 flex gap-2" role="group" aria-label="Quick amounts">
            {BUY_PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                disabled={blocked}
                aria-pressed={eth === p}
                onClick={() => setEth(p)}
                className={`rounded-lg border px-3 py-1 text-xs font-semibold disabled:opacity-50 ${
                  eth === p
                    ? "border-accent/60 bg-accent/10 text-pop"
                    : "border-ink-700 text-zinc-300 hover:text-zinc-50"
                }`}
              >
                {p} ETH
              </button>
            ))}
          </div>
          <FlipButton to="sell" symbol={symbol} />
          <ReceiveBox
            caption={received !== null ? "You received" : "You receive (estimated)"}
            amount={received ?? (shownBuy ? formatUnits(shownBuy.expectedOut, 18, 6) : null)}
            chip={<TokenChip symbol={symbol} address={address} />}
            footer={
              shownBuy
                ? `At least ${formatUnits(shownBuy.minReceived, 18, 6)} ${symbol}, or the swap is cancelled`
                : received !== null
                  ? "Measured on the chain."
                  : "Review the buy to get a checked quote."
            }
          />
        </div>
        <SlippageSetting
          value={slippage}
          onChange={setSlippage}
          minBps={10}
          maxBps={BUY_SLIPPAGE_MAX_BPS}
          disabled={blocked}
        />
        {eth !== "" && wei === null ? (
          <p className="text-xs text-amber-300">Enter a positive ETH amount.</p>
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
            Your wallet changed, so the prepared buy cannot be sent. Prepare a new one.
          </p>
        ) : null}
        <Body state={view} symbol={symbol} remainingMs={remainingMs} />
        {state.phase === "unknown" ? (
          <button
            type="button"
            className={secondaryButton}
            onClick={() => {
              setState({ phase: "idle" });
              setNotice(null);
            }}
          >
            I checked my wallet: allow a new buy
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** One poll of the read-only status route. Null when the answer is not usable this time. */
async function fetchStatus(
  hash: `0x${string}`,
  buy: CheckedBuy,
  signal: AbortSignal,
): Promise<TradeTxObserved | null> {
  try {
    const url = `/api/tx/${hash}?account=${buy.sender}&token=${buy.token}`;
    const res = await fetch(url, { method: "GET", signal, cache: "no-store" });
    if (res.status !== 200) return null;
    const body: unknown = await res.json();
    const data =
      typeof body === "object" && body !== null ? (body as { data?: unknown }).data : null;
    return parseTxStatus(data, { hash, account: buy.sender, token: buy.token });
  } catch {
    return null;
  }
}

function Body({
  state,
  symbol,
  remainingMs,
}: {
  state: State;
  symbol: string;
  remainingMs: number;
}) {
  if (state.phase === "ready") {
    if (remainingMs <= 0) {
      return (
        <p className="text-sm text-amber-300" role="status">
          The prepared buy expired and was removed. Prepare a new one.
        </p>
      );
    }
    const remaining = Math.ceil(remainingMs / 1000);
    return (
      <div className="space-y-2">
        <Summary buy={state.buy} symbol={symbol} />
        <p className="text-xs text-zinc-400" role="status">
          Can be sent for about {remaining} more second{remaining === 1 ? "" : "s"}. The router
          rejects it after the deadline, 60 seconds after the block it was checked at. Gas is not
          included.
        </p>
      </div>
    );
  }
  if (state.phase === "confirming") {
    return (
      <div className="space-y-2">
        <StatusBox tone="pending" title="Waiting for your wallet">
          <p>Check the amount, the network and the destination there.</p>
        </StatusBox>
        <Summary buy={state.buy} symbol={symbol} />
      </div>
    );
  }
  if (state.phase === "submitted") {
    return (
      <StatusBox
        tone="pending"
        title={
          state.status ? TX_STATE_TEXT[state.status.state] : "Sent by your wallet. Looking it up."
        }
      >
        <TxLine hash={state.hash} />
      </StatusBox>
    );
  }
  if (state.phase === "confirmed") {
    return (
      <StatusBox
        tone="success"
        title={`${TX_STATE_TEXT.confirmed} You received ${formatUnits(BigInt(state.status.received), 18, 6)} ${symbol}.`}
      >
        <TxLine hash={state.hash} block={state.status.blockNumber ?? null} />
      </StatusBox>
    );
  }
  if (state.phase === "failed") {
    return (
      <StatusBox tone="error" title={TX_STATE_TEXT.failed}>
        <TxLine hash={state.hash} />
      </StatusBox>
    );
  }
  if (state.phase === "unknown") {
    return (
      <StatusBox tone="warn" title={`Outcome unknown. ${state.text}`}>
        {state.hash ? <TxLine hash={state.hash} /> : null}
      </StatusBox>
    );
  }
  return null;
}

function Summary({ buy, symbol }: { buy: CheckedBuy; symbol: string }) {
  const f = buy.fees;
  const rows: DetailRow[] = [
    { label: "You spend", value: `${formatUnits(buy.amountIn, 18, 8)} ETH` },
    { label: "Expected to receive", value: `${formatUnits(buy.expectedOut, 18, 6)} ${symbol}` },
    {
      label: `Minimum received (${buy.slippageBps} bps slippage)`,
      value: `${formatUnits(buy.minReceived, 18, 6)} ${symbol}`,
    },
  ];
  const rate = rateText(buy.amountIn, buy.expectedOut, "ETH", symbol, 6);
  if (rate) rows.push({ label: "Rate (after tax)", value: rate });
  const high = buy.warnings.includes("price_impact_above_warning");
  rows.push({
    label: "Price impact (after tax)",
    value: formatBpsAsPercent(buy.priceImpactBps),
    tone: high ? "warn" : undefined,
  });
  rows.push({ label: "Effective buy tax now", value: formatBpsAsPercent(f.combinedBps) });
  if (f.surchargeBps > 0) {
    rows.push({ label: "of which launch surcharge", value: formatBpsAsPercent(f.surchargeBps) });
  }
  rows.push({ label: "Network", value: tradeNetworkLabel(buy.chainId) });
  rows.push({ label: "Tokens go to", value: buy.sender });
  return (
    <>
      {high ? <StatusBox tone="warn" title="High price impact." /> : null}
      <Details label="Buy details" rows={rows} />
      <TaxNote />
    </>
  );
}
