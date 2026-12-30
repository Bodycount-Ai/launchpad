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
  rateText,
  secondaryButton,
  type DetailRow,
} from "@/components/token/swap-ui";
import { TaxNote } from "@/components/token/tax-note";
import { SwapBalance } from "@/components/wallet/swap-balance";
import { useWallet } from "@/components/wallet/wallet-context";
import { formatUnits } from "@/lib/wallet/amount";
import {
  UNSUPPORTED_TEXT,
  UNVERIFIABLE_TEXT,
  formatBpsAsPercent,
  isPreviewableAddress,
  makeExpiryAnchor,
  msUntilExpiry,
  parseEthToWei,
  parseUnverifiableEnvelope,
  parseSlippageBps,
  serverTimeMs,
  type ExpiryAnchor,
} from "@/lib/trade/quote-view";
import {
  SELL_MISSING_TEXT,
  SELL_REFUSED_TEXT,
  parseSellPreviewResponse,
  parseSellerAddress,
} from "@/lib/trade/sell-view";
import type { TradeSellPreview } from "@/lib/trade/types";

type State =
  | { phase: "idle" }
  | { phase: "loading" }
  /** `anchor`: where the answer sits on the server's clock (null for results with no expiry). */
  | { phase: "done"; preview: TradeSellPreview; anchor: ExpiryAnchor | null }
  | { phase: "failed"; message: string };

const field =
  "w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-zinc-100 tabular-nums focus:border-accent focus:outline-none";

/**
 * Read-only SELL preview. It asks the server's sell-preview route (GET only) when the user presses
 * the button, never on a timer, and shows what came back. It cannot approve, sign or send anything,
 * and it never asks the wallet for anything: the connected account, if any, is only copied into
 * the seller field when the user presses a button, and it stays an unauthenticated claim. The
 * expiry is counted from when the answer arrived in this browser, as in the buy preview. Shown in
 * the swap card's layout (swap-ui.tsx); the balance line and its MAX are SwapBalance's, which only
 * fills the amount field.
 */
export function SellPreview({ address, symbol }: { address: string; symbol: string }) {
  const { snapshot } = useWallet();
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState("100");
  const [seller, setSeller] = useState("");
  const [state, setState] = useState<State>({ phase: "idle" });
  /** This device's two clocks, as last read. Only differences of readings are ever used. */
  const [now, setNow] = useState({ perfMs: 0, wallMs: 0 });
  const abort = useRef<AbortController | null>(null);

  const units = parseEthToWei(amount);
  const bps = parseSlippageBps(slippage);
  const sender = parseSellerAddress(seller);
  const addressOk = isPreviewableAddress(address);
  const inputsOk = addressOk && units !== null && bps !== null && sender !== null;
  const connected = snapshot.phase === "connected" ? snapshot.account : null;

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
    // Both addresses go into the URL only in their exact lower-case form.
    if (!isPreviewableAddress(address) || units === null || bps === null || sender === null) {
      return;
    }
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setState({ phase: "loading" });
    try {
      const query = `amountIn=${units.toString()}&slippageBps=${bps}&sender=${sender}`;
      const url = `/api/tokens/${address}/sell-preview?${query}`;
      const sentPerfMs = performance.now();
      const sentWallMs = Date.now();
      const res = await fetch(url, { method: "GET", signal: ctl.signal, cache: "no-store" });
      if (res.status === 429) {
        setState({ phase: "failed", message: "Too many requests. Wait a minute and try again." });
        return;
      }
      if (res.status === 400) {
        setState({
          phase: "failed",
          message: "That amount, slippage or seller was not accepted.",
        });
        return;
      }
      const body: unknown = await res.json();
      const receivedPerfMs = performance.now();
      const receivedWallMs = Date.now();
      const expected = { token: address, amountIn: units.toString(), slippageBps: bps, sender };
      let preview: TradeSellPreview | null = null;
      let anchor: ExpiryAnchor | null = null;
      if (res.status === 503) {
        preview = parseUnverifiableEnvelope(body, address) as TradeSellPreview | null;
      } else if (res.status === 200 && typeof body === "object" && body !== null) {
        const wrapped = body as { data?: unknown; fetchedAt?: unknown };
        preview = parseSellPreviewResponse(wrapped.data, expected);
        if (preview?.status === "sell_previewed") {
          // As in the buy preview: the server's expiry on the server's clock, with the whole round
          // trip counted against the answer. No usable stamp from the server means no figures.
          const serverFetchedMs = serverTimeMs(wrapped.fetchedAt, preview.quotedAt);
          if (serverFetchedMs === null) preview = null;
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
      if (!preview) {
        setState({ phase: "failed", message: "The answer was not in the expected form." });
        return;
      }
      setNow({ perfMs: receivedPerfMs, wallMs: receivedWallMs });
      setState({ phase: "done", preview, anchor });
    } catch (e) {
      if (ctl.signal.aborted) return;
      void e;
      setState({ phase: "failed", message: "The preview could not be loaded." });
    }
  }

  const shown =
    state.phase === "done" &&
    state.preview.status === "sell_previewed" &&
    state.anchor !== null &&
    units !== null &&
    BigInt(state.preview.amountIn) === units &&
    state.preview.slippageBps === bps &&
    state.preview.sender === sender &&
    msUntilExpiry(state.preview.expiresAt, state.anchor, now.perfMs, now.wallMs) > 0
      ? state.preview
      : null;
  const changed =
    state.phase === "done" &&
    (units === null ||
      ("amountIn" in state.preview && BigInt(state.preview.amountIn) !== units) ||
      ("slippageBps" in state.preview && state.preview.slippageBps !== bps) ||
      ("sender" in state.preview && state.preview.sender !== sender));

  return (
    <section aria-labelledby="sell-heading" className="space-y-3">
      <h3 id="sell-heading" className="sr-only">
        Sell quote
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
            caption="You sell"
            label={`${symbol} to sell`}
            placeholder="0"
            value={amount}
            onChange={setAmount}
            invalid={amount !== "" && units === null}
            chip={<TokenChip symbol={symbol} address={address} />}
            footer={<SwapBalance token={address} symbol={symbol} onMax={setAmount} />}
          />
          <FlipButton to="buy" symbol={symbol} />
          <ReceiveBox
            caption="You receive (estimated)"
            amount={shown ? formatUnits(BigInt(shown.expectedOut), 18, 8) : null}
            chip={<TokenChip symbol="ETH" />}
            footer={
              shown
                ? `At least ${formatUnits(BigInt(shown.minReceived), 18, 8)} ETH after slippage`
                : changed
                  ? "The amount, slippage or seller changed. Get a new quote."
                  : "Get a quote to see what you would receive."
            }
          />
        </div>
        <div className="space-y-1">
          <label className="block space-y-1 text-xs text-zinc-400">
            Seller address
            <input
              className={field}
              autoComplete="off"
              spellCheck={false}
              placeholder="0x…"
              value={seller}
              onChange={(e) => setSeller(e.target.value)}
              aria-invalid={seller !== "" && sender === null}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {connected ? (
              <button
                type="button"
                className={secondaryButton}
                onClick={() => setSeller(connected)}
              >
                Use connected wallet
              </button>
            ) : (
              <p className="text-xs text-zinc-400">
                The quote is for this address: it checks its balance and approvals.
              </p>
            )}
            {seller !== "" && sender === null ? (
              <span className="text-xs text-amber-300">Enter a 0x address of 40 hex digits.</span>
            ) : null}
          </div>
        </div>
        <SlippageSetting value={slippage} onChange={setSlippage} minBps={10} maxBps={300} />
        {amount !== "" && units === null ? (
          <p className="text-xs text-amber-300">Enter a positive token amount.</p>
        ) : null}
        <PrimaryButton type="submit" disabled={!inputsOk} busy={state.phase === "loading"}>
          {state.phase === "loading"
            ? "Getting a quote…"
            : units === null
              ? "Enter an amount"
              : sender === null
                ? "Enter the seller address"
                : shown
                  ? "Refresh quote"
                  : "Get quote"}
        </PrimaryButton>
      </form>
      <p className="text-xs text-zinc-400">
        Quote only. Nothing can be sold, approved or sent from this card, and nothing is signed.
        Anyone can type any seller address, so a quote says nothing about who controls it.
      </p>
      <div aria-live="polite" className="space-y-3">
        {state.phase === "failed" ? <StatusBox tone="warn" title={state.message} /> : null}
        {state.phase === "done" && !changed ? (
          <Result preview={state.preview} symbol={symbol} anchor={state.anchor} now={now} />
        ) : null}
      </div>
    </section>
  );
}

function Result({
  preview,
  symbol,
  anchor,
  now,
}: {
  preview: TradeSellPreview;
  symbol: string;
  anchor: ExpiryAnchor | null;
  now: { perfMs: number; wallMs: number };
}) {
  if (preview.status === "unsupported") {
    return <StatusBox tone="info" title={UNSUPPORTED_TEXT} />;
  }
  if (preview.status === "unverifiable") {
    return (
      <StatusBox
        tone="warn"
        title={`Unverified: ${UNVERIFIABLE_TEXT[preview.reason]} No figures are shown.`}
      />
    );
  }
  if (preview.status === "refused") {
    return (
      <div className="space-y-2">
        <StatusBox tone="warn" title="No preview: refused by the limits.">
          <ul className="list-disc space-y-1 pl-5">
            {preview.reasons.map((r) => (
              <li key={r}>{SELL_REFUSED_TEXT[r]}</li>
            ))}
          </ul>
        </StatusBox>
        {preview.fees ? (
          <p className="text-xs text-zinc-400">
            Effective sell tax now: {formatBpsAsPercent(preview.fees.combinedBps)}
            {preview.fees.surchargeBps > 0
              ? `, of which launch surcharge ${formatBpsAsPercent(preview.fees.surchargeBps)}`
              : ""}
            .
          </p>
        ) : null}
        <TaxNote />
      </div>
    );
  }
  // Only the server's `expiresAt` decides, on the server's clock. No time left: no figures at all.
  const remainingMs =
    anchor === null ? 0 : msUntilExpiry(preview.expiresAt, anchor, now.perfMs, now.wallMs);
  if (remainingMs <= 0) {
    return (
      <p className="text-sm text-amber-300" role="status">
        This preview has expired and its figures have been removed. Get a new preview.
      </p>
    );
  }
  const remaining = Math.ceil(remainingMs / 1000);
  const f = preview.fees;
  const r = preview.readiness;
  const rows: DetailRow[] = [
    { label: "You sell", value: `${formatUnits(BigInt(preview.amountIn), 18, 6)} ${symbol}` },
    {
      label: "Seller holds (read at that block)",
      value: `${formatUnits(BigInt(r.balance), 18, 6)} ${symbol}`,
    },
    {
      label: "Expected to receive",
      value: `${formatUnits(BigInt(preview.expectedOut), 18, 8)} ETH`,
    },
    {
      label: `Minimum received (${preview.slippageBps} bps slippage)`,
      value: `${formatUnits(BigInt(preview.minReceived), 18, 8)} ETH`,
    },
  ];
  const rate = rateText(BigInt(preview.amountIn), BigInt(preview.expectedOut), symbol, "ETH", 12);
  if (rate) rows.push({ label: "Rate (after tax)", value: rate });
  rows.push({ label: "Effective sell tax now", value: formatBpsAsPercent(f.combinedBps) });
  if (f.surchargeBps > 0) {
    rows.push({ label: "of which launch surcharge", value: formatBpsAsPercent(f.surchargeBps) });
  }
  rows.push({
    label: "Total shortfall vs spot price",
    value: formatBpsAsPercent(preview.totalShortfallBps),
    tone: preview.warnings.includes("shortfall_above_warning") ? "warn" : undefined,
  });
  rows.push({ label: "Price impact (after tax)", value: "Unavailable for sells" });
  return (
    <div className="space-y-2">
      {preview.warnings.includes("shortfall_above_warning") ? (
        <StatusBox
          tone="warn"
          title={`This sell gets noticeably less than the spot value: more than the sell tax plus ${formatBpsAsPercent(preview.policy.warnPriceImpactBps)}.`}
        />
      ) : null}
      <Details label="Quote details" rows={rows} />
      {r.ready ? (
        <p className="text-sm text-zinc-300">
          This seller holds the tokens and has every approval in place. The exact sell was simulated
          at the same block and succeeded. It was not sent, and cannot be from here.
        </p>
      ) : (
        <div className="space-y-1">
          <p className="text-sm text-zinc-300">
            This seller could not sell this amount yet. Only the quote was simulated:
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-300">
            {r.missing.map((m) => (
              <li key={m}>{SELL_MISSING_TEXT[m]}</li>
            ))}
          </ul>
          <p className="text-xs text-zinc-400">Approvals cannot be made from this page.</p>
        </div>
      )}
      <p className="text-xs text-zinc-400" role="status">
        Valid for about {remaining} more second{remaining === 1 ? "" : "s"}, counted on the
        server&apos;s clock, shortened by the request time. Block{" "}
        {preview.block.number.toLocaleString("en-US")}. A transaction built from it would expire 60
        seconds after that block. Gas is not included.
      </p>
      <TaxNote />
    </div>
  );
}
