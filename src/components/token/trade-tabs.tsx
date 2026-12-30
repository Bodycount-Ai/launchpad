"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { SIDE_EVENT, requestTradeSide, type SwapSide } from "@/components/token/swap-ui";

type Side = SwapSide;
const SIDES: readonly Side[] = ["buy", "sell"];
const LABEL: Record<Side, string> = { buy: "Smash", sell: "Ghost it" };

/**
 * The Buy / Sell switch on a token page. It only chooses which of the two panels the server gave it
 * is visible: it fetches nothing, reads no wallet and sends nothing. Both panels stay mounted (the
 * hidden one is `hidden`), so an amount typed on one side is kept when the person switches.
 */
export function TradeTabs({ buy, sell }: { buy: ReactNode; sell: ReactNode }) {
  const [side, setSide] = useState<Side>("buy");
  const base = useId();
  const tabs = useRef<Record<Side, HTMLButtonElement | null>>({ buy: null, sell: null });
  const tabId = (s: Side) => `${base}-${s}-tab`;
  const panelId = (s: Side) => `${base}-${s}-panel`;

  useEffect(() => {
    function onSide(e: Event) {
      const next = (e as CustomEvent<unknown>).detail;
      if (next === "buy" || next === "sell") setSide(next);
    }
    window.addEventListener(SIDE_EVENT, onSide);
    return () => window.removeEventListener(SIDE_EVENT, onSide);
  }, []);

  // A link to this page ending in #buy or #sell (the CSWAP page's Buy and Sell) opens that side and
  // scrolls to the swap card. Only the side changes: the panels and what they send stay the same.
  useEffect(() => {
    function fromHash() {
      const next =
        window.location.hash === "#sell" ? "sell" : window.location.hash === "#buy" ? "buy" : null;
      if (!next) return;
      setSide(next);
      document.getElementById("trade")?.scrollIntoView({ block: "start" });
    }
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") {
      return;
    }
    e.preventDefault();
    const next: Side =
      e.key === "Home" ? "buy" : e.key === "End" ? "sell" : side === "buy" ? "sell" : "buy";
    setSide(next);
    tabs.current[next]?.focus();
  }

  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label="Buy or sell"
        className="border-ink-700 bg-ink-950 grid grid-cols-2 gap-1 rounded-xl border p-1"
        onKeyDown={onKeyDown}
      >
        {SIDES.map((s) => (
          <button
            key={s}
            ref={(el) => {
              tabs.current[s] = el;
            }}
            type="button"
            role="tab"
            id={tabId(s)}
            aria-selected={side === s}
            aria-controls={panelId(s)}
            tabIndex={side === s ? 0 : -1}
            onClick={() => setSide(s)}
            className={
              side === s
                ? "font-display rounded-lg px-4 py-2 text-lg tracking-wide uppercase " +
                  (s === "buy" ? "bg-accent text-zinc-50" : "text-ink-950 bg-zinc-50")
                : "font-display hover:bg-ink-800 rounded-lg px-4 py-2 text-lg tracking-wide text-zinc-400 uppercase hover:text-zinc-100"
            }
          >
            {LABEL[s]}
          </button>
        ))}
      </div>
      {SIDES.map((s) => (
        <div
          key={s}
          role="tabpanel"
          id={panelId(s)}
          aria-labelledby={tabId(s)}
          hidden={side !== s}
          className="space-y-4"
        >
          {s === "buy" ? buy : sell}
        </div>
      ))}
    </div>
  );
}

/**
 * Phone only: a bar fixed to the bottom of the screen with Buy and Sell. A press shows that side of
 * the switch above and scrolls to it. It fetches nothing and reads no wallet.
 */
export function TradeBar({ symbol }: { symbol: string }) {
  function open(side: Side) {
    requestTradeSide(side);
    document.getElementById("trade")?.scrollIntoView({ block: "start" });
  }
  return (
    <div className="border-ink-800 bg-ink-950/95 fixed inset-x-0 bottom-0 z-20 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
      <p className="sr-only">Trade {symbol}</p>
      <div className="mx-auto grid max-w-md grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => open("buy")}
          className="bg-accent font-display rounded-2xl py-3 text-xl tracking-wide text-zinc-50 uppercase"
        >
          Smash
        </button>
        <button
          type="button"
          onClick={() => open("sell")}
          className="font-display rounded-2xl border-2 border-zinc-50 py-3 text-xl tracking-wide text-zinc-50 uppercase"
        >
          Ghost it
        </button>
      </div>
    </div>
  );
}

/**
 * Shown in place of the buy or sell panel wherever the app cannot send trades: every deployment
 * that is neither a local fork test (src/server/trade/fork.ts) nor has Base mainnet trading enabled
 * (src/server/trade/mainnet.ts, off by default). `children` is the read-only quote card. The button
 * is disabled and has no handler: it only shows where the action will be once trading is switched on.
 */
export function TradingNotLive({
  side,
  symbol,
  children,
}: {
  side: Side;
  symbol: string;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-3">
      {children}
      <div className="border-ink-800 bg-ink-950/60 flex items-center gap-3 rounded-xl border p-3">
        <button
          type="button"
          disabled
          aria-describedby={`trading-not-live-${side}`}
          className="border-ink-700 bg-ink-850 shrink-0 cursor-not-allowed rounded-lg border px-3 py-2 text-xs font-bold text-zinc-400"
        >
          {LABEL[side]} {symbol}
        </button>
        <p id={`trading-not-live-${side}`} className="text-xs text-zinc-400">
          Trading is switched off on this server: nothing can be sent on Base from here. You can
          still get a quote.
        </p>
      </div>
    </div>
  );
}
