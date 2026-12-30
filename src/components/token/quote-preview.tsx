"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Details,
  FlipButton,
  PayBox,
  PrimaryButton,
  ReceiveBox,
  SlippageSetting,
  StatusBox,
  TokenChip,
  rateText,
  type DetailRow,
} from "@/components/token/swap-ui";
import { TaxNote } from "@/components/token/tax-note";
import { formatUnits } from "@/lib/wallet/amount";
import {
  REFUSED_TEXT,
  UNSUPPORTED_TEXT,
  UNVERIFIABLE_TEXT,
  formatBpsAsPercent,
  isPreviewableAddress,
  makeExpiryAnchor,
  msUntilExpiry,
  parseEthToWei,
  parseQuoteResponse,
  parseUnverifiableEnvelope,
  parseSlippageBps,
  serverTimeMs,
  type ExpiryAnchor,
} from "@/lib/trade/quote-view";
import type { TradeQuote } from "@/lib/trade/types";

type State =
  | { phase: "idle" }
  | { phase: "loading" }
  /** `anchor`: where the answer sits on the server's clock (null for results with no expiry). */
  | { phase: "done"; quote: TradeQuote; anchor: ExpiryAnchor | null }
  | { phase: "failed"; message: string };

/**
 * Read-only buy preview. It asks the server's quote route (GET only) when the user presses the
 * button, never on a timer, and shows what came back, in the swap card's layout (swap-ui.tsx). It
 * holds no wallet, signs nothing and builds no transaction. A changed amount or slippage hides the
 * figures until a new quote is asked for, so they always belong to what the boxes show. The expiry is counted from when the answer arrived in this browser, so a
 * wrong device clock cannot make an old quote look fresh.
 */
export function QuotePreview({
  address,
  symbol,
  balance,
}: {
  address: string;
  symbol: string;
  /** The ETH balance line, composed by the page (this card itself reads no wallet). */
  balance?: ReactNode;
}) {
  const [eth, setEth] = useState("");
  const [slippage, setSlippage] = useState("100");
  const [state, setState] = useState<State>({ phase: "idle" });
  /** This device's two clocks, as last read. Only differences of readings are ever used. */
  const [now, setNow] = useState({ perfMs: 0, wallMs: 0 });
  const abort = useRef<AbortController | null>(null);

  const wei = parseEthToWei(eth);
  const bps = parseSlippageBps(slippage);
  const addressOk = isPreviewableAddress(address);
  const inputsOk = addressOk && wei !== null && bps !== null;

  useEffect(() => () => abort.current?.abort(), []);

  const ticking = state.phase === "done" && state.anchor !== null;
  useEffect(() => {
    if (!ticking) return;
    const tick = () => setNow({ perfMs: performance.now(), wallMs: Date.now() });
    const id = setInterval(tick, 250);
    // A hidden tab may not run timers: re-check the moment it can be seen again.
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, [ticking]);

  async function request() {
    // The address goes into a URL path: only ever in its exact lower-case form.
    if (!isPreviewableAddress(address) || wei === null || bps === null) return;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setState({ phase: "loading" });
    try {
      const url = `/api/tokens/${address}/quote?amountIn=${wei.toString()}&slippageBps=${bps}`;
      // Both device clocks are read before the request leaves, to bound the round trip below.
      const sentPerfMs = performance.now();
      const sentWallMs = Date.now();
      const res = await fetch(url, { method: "GET", signal: ctl.signal, cache: "no-store" });
      if (res.status === 429) {
        setState({ phase: "failed", message: "Too many requests. Wait a minute and try again." });
        return;
      }
      if (res.status === 400) {
        setState({ phase: "failed", message: "That amount or slippage was not accepted." });
        return;
      }
      const body: unknown = await res.json();
      const receivedPerfMs = performance.now();
      const receivedWallMs = Date.now();
      const expected = { token: address, amountIn: wei.toString(), slippageBps: bps };
      let quote: TradeQuote | null = null;
      let anchor: ExpiryAnchor | null = null;
      if (res.status === 503) {
        quote = parseUnverifiableEnvelope(body, address);
      } else if (res.status === 200 && typeof body === "object" && body !== null) {
        const wrapped = body as { data?: unknown; fetchedAt?: unknown };
        quote = parseQuoteResponse(wrapped.data, expected);
        if (quote?.status === "quoted") {
          // Expiry is the server's, on the server's clock. The server's time at receipt is bounded
          // ABOVE by its stamp plus the whole round trip, so network delay can never give time
          // back to a slow answer. No usable stamp from the server means no quote.
          const serverFetchedMs = serverTimeMs(wrapped.fetchedAt, quote.quotedAt);
          if (serverFetchedMs === null) quote = null;
          else {
            anchor = makeExpiryAnchor({
              serverFetchedMs,
              sentPerfMs,
              sentWallMs,
              receivedPerfMs,
              receivedWallMs,
            });
          }
        }
      }
      if (!quote) {
        setState({ phase: "failed", message: "The answer was not in the expected form." });
        return;
      }
      setNow({ perfMs: receivedPerfMs, wallMs: receivedWallMs });
      setState({ phase: "done", quote, anchor });
    } catch (e) {
      if (ctl.signal.aborted) return;
      void e;
      setState({ phase: "failed", message: "The preview could not be loaded." });
    }
  }

  // The checked figures, only while they are live and for exactly the amount and slippage shown.
  const shown =
    state.phase === "done" &&
    state.quote.status === "quoted" &&
    state.anchor !== null &&
    wei !== null &&
    BigInt(state.quote.amountIn) === wei &&
    state.quote.slippageBps === bps &&
    msUntilExpiry(state.quote.expiresAt, state.anchor, now.perfMs, now.wallMs) > 0
      ? state.quote
      : null;
  const changed =
    state.phase === "done" &&
    (wei === null ||
      ("amountIn" in state.quote && BigInt(state.quote.amountIn) !== wei) ||
      ("slippageBps" in state.quote && state.quote.slippageBps !== bps));

  return (
    <section aria-labelledby="quote-heading" className="space-y-3">
      <h3 id="quote-heading" className="sr-only">
        Buy quote
      </h3>
      {!addressOk ? (
        <p className="text-sm text-amber-300">
          This token&apos;s address is not in a form that can be previewed.
        </p>
      ) : null}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void request();
        }}
      >
        <div>
          <PayBox
            caption="You pay"
            label="ETH to spend"
            placeholder="0"
            value={eth}
            onChange={setEth}
            invalid={eth !== "" && wei === null}
            chip={<TokenChip symbol="ETH" />}
            footer={balance}
          />
          <FlipButton to="sell" symbol={symbol} />
          <ReceiveBox
            caption="You receive (estimated)"
            amount={shown ? formatUnits(BigInt(shown.expectedOut), 18, 6) : null}
            chip={<TokenChip symbol={symbol} address={address} />}
            footer={
              shown
                ? `At least ${formatUnits(BigInt(shown.minReceived), 18, 6)} ${symbol} after slippage`
                : changed
                  ? "The amount or slippage changed. Get a new quote."
                  : "Get a quote to see what you would receive."
            }
          />
        </div>
        <SlippageSetting value={slippage} onChange={setSlippage} minBps={10} maxBps={1000} />
        {eth !== "" && wei === null ? (
          <p className="text-xs text-amber-300">Enter a positive ETH amount.</p>
        ) : null}
        <PrimaryButton type="submit" disabled={!inputsOk} busy={state.phase === "loading"}>
          {state.phase === "loading"
            ? "Getting a quote…"
            : wei === null
              ? "Enter an amount"
              : shown
                ? "Refresh quote"
                : "Get quote"}
        </PrimaryButton>
      </form>
      <p className="text-xs text-zinc-400">
        Quote only. Nothing can be bought or sent from this card and no wallet is asked for
        anything. Figures are read from the chain and can move.
      </p>
      <div aria-live="polite" className="space-y-3">
        {state.phase === "failed" ? <StatusBox tone="warn" title={state.message} /> : null}
        {state.phase === "done" && !changed ? (
          <Result quote={state.quote} symbol={symbol} anchor={state.anchor} now={now} />
        ) : null}
      </div>
    </section>
  );
}

function Result({
  quote,
  symbol,
  anchor,
  now,
}: {
  quote: TradeQuote;
  symbol: string;
  anchor: ExpiryAnchor | null;
  now: { perfMs: number; wallMs: number };
}) {
  if (quote.status === "unsupported") {
    return <StatusBox tone="info" title={UNSUPPORTED_TEXT} />;
  }
  if (quote.status === "unverifiable") {
    return (
      <StatusBox
        tone="warn"
        title={`Unverified: ${UNVERIFIABLE_TEXT[quote.reason]} No figures are shown.`}
      />
    );
  }
  if (quote.status === "refused") {
    return (
      <div className="space-y-2">
        <StatusBox tone="warn" title="No preview: refused by the limits.">
          <ul className="list-disc space-y-1 pl-5">
            {quote.reasons.map((r) => (
              <li key={r}>{REFUSED_TEXT[r]}</li>
            ))}
          </ul>
        </StatusBox>
        {quote.fees ? (
          <p className="text-xs text-zinc-400">
            Effective buy tax now: {formatBpsAsPercent(quote.fees.combinedBps)}
            {quote.fees.surchargeBps > 0
              ? `, of which launch surcharge ${formatBpsAsPercent(quote.fees.surchargeBps)}`
              : ""}
            .
          </p>
        ) : null}
        {quote.priceImpactBps !== undefined ? (
          <p className="text-xs text-zinc-400">
            Price impact: {formatBpsAsPercent(quote.priceImpactBps)}.
          </p>
        ) : null}
        <TaxNote />
      </div>
    );
  }
  // Only the server's `expiresAt` decides, on the server's clock (this device's clock supplies just
  // the offset measured when the answer arrived). No offset, or no time left: no figures at all.
  const remainingMs =
    anchor === null ? 0 : msUntilExpiry(quote.expiresAt, anchor, now.perfMs, now.wallMs);
  if (remainingMs <= 0) {
    return (
      <p className="text-sm text-amber-300" role="status">
        This preview has expired and its figures have been removed. Get a new preview.
      </p>
    );
  }
  const remaining = Math.ceil(remainingMs / 1000);
  const f = quote.fees;
  const high = quote.warnings.includes("price_impact_above_warning");
  const rows: DetailRow[] = [
    { label: "You spend", value: `${formatUnits(BigInt(quote.amountIn), 18, 8)} ETH` },
    {
      label: "Expected to receive",
      value: `${formatUnits(BigInt(quote.expectedOut), 18, 6)} ${symbol}`,
    },
    {
      label: `Minimum received (${quote.slippageBps} bps slippage)`,
      value: `${formatUnits(BigInt(quote.minReceived), 18, 6)} ${symbol}`,
    },
  ];
  const rate = rateText(BigInt(quote.amountIn), BigInt(quote.expectedOut), "ETH", symbol, 6);
  if (rate) rows.push({ label: "Rate (after tax)", value: rate });
  rows.push({
    label: "Price impact (after tax)",
    value: formatBpsAsPercent(quote.priceImpactBps),
    tone: high ? "warn" : undefined,
  });
  rows.push({ label: "Effective buy tax now", value: formatBpsAsPercent(f.combinedBps) });
  if (f.surchargeBps > 0) {
    rows.push({ label: "of which launch surcharge", value: formatBpsAsPercent(f.surchargeBps) });
  }
  rows.push({
    label: "Total shortfall vs spot price",
    value: formatBpsAsPercent(quote.totalShortfallBps),
  });
  return (
    <div className="space-y-2">
      {high ? (
        <StatusBox
          tone="warn"
          title={`High price impact: above ${formatBpsAsPercent(quote.policy.warnPriceImpactBps)}.`}
        />
      ) : null}
      <Details label="Quote details" rows={rows} />
      <p className="text-xs text-zinc-400" role="status">
        Valid for about {remaining} more second{remaining === 1 ? "" : "s"}, counted on the
        server&apos;s clock, shortened by the request time. Block{" "}
        {quote.block.number.toLocaleString("en-US")}. Gas is not included.
      </p>
      <TaxNote />
    </div>
  );
}
