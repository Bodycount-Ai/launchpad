"use client";

import { useId, useState, type ReactNode } from "react";
import { TokenAvatar } from "@/components/token/token-avatar";
import { formatUnits } from "@/lib/wallet/amount";

/**
 * The swap card's look, shared by the buy and sell previews and the buy and sell panels. Everything
 * here is presentation only: it fetches nothing, reads no wallet and sends nothing. Each panel keeps
 * its own state, checks and requests, and passes plain values and handlers in.
 */

export type SwapSide = "buy" | "sell";

/** A page-local event: asks the Buy / Sell switch (trade-tabs.tsx) to show that side. */
export const SIDE_EVENT = "bodycount:trade-side";
/** A page-local event: asks the header's wallet button (wallet-button.tsx) to open its panel. */
export const OPEN_WALLET_EVENT = "bodycount:open-wallet";

export function requestTradeSide(side: SwapSide) {
  window.dispatchEvent(new CustomEvent(SIDE_EVENT, { detail: side }));
}

export function requestWalletPanel() {
  window.dispatchEvent(new CustomEvent(OPEN_WALLET_EVENT));
}

/** The small token label in a swap box: ETH, or the page's token with its monogram. */
export function TokenChip({ symbol, address }: { symbol: string; address?: string }) {
  return (
    <span className="border-ink-700 bg-ink-850 inline-flex shrink-0 items-center gap-1.5 rounded-full border py-1 pr-3 pl-1 text-sm font-semibold text-zinc-100">
      {address ? (
        <TokenAvatar address={address} symbol={symbol} size="sm" />
      ) : (
        <span
          aria-hidden="true"
          className="bg-ink-600 flex h-6 w-6 items-center justify-center rounded-full text-xs text-zinc-100"
        >
          Ξ
        </span>
      )}
      <span className="max-w-[7rem] truncate">{symbol}</span>
    </span>
  );
}

const box = "border-ink-700 bg-ink-950 rounded-2xl border p-4 focus-within:border-accent/70";

/**
 * The "You pay" box: a large amount field with the token it is in. `label` is the field's name for
 * assistive technology; `caption` is the small visible word above it.
 */
export function PayBox({
  caption,
  label,
  value,
  onChange,
  disabled,
  invalid,
  placeholder,
  chip,
  footer,
}: {
  caption: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  placeholder: string;
  chip: ReactNode;
  footer?: ReactNode;
}) {
  const id = useId();
  return (
    <div className={box}>
      <label htmlFor={id} className="text-xs font-medium text-zinc-400">
        {caption}
      </label>
      <div className="mt-1 flex items-center gap-3">
        <input
          id={id}
          aria-label={label}
          className="min-w-0 flex-1 bg-transparent text-3xl font-semibold text-zinc-50 tabular-nums placeholder:text-zinc-400 focus:outline-none disabled:opacity-60"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid}
        />
        {chip}
      </div>
      <div className="mt-2 min-h-5 text-xs text-zinc-400">{footer}</div>
    </div>
  );
}

/** The "You receive" box. `amount` is null until a checked quote is showing. */
export function ReceiveBox({
  caption,
  amount,
  chip,
  footer,
}: {
  caption: string;
  amount: string | null;
  chip: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="border-ink-700 bg-ink-950 rounded-2xl border p-4">
      <p className="text-xs font-medium text-zinc-400">{caption}</p>
      <div className="mt-1 flex items-center gap-3">
        <p
          className={
            amount === null
              ? "min-w-0 flex-1 truncate text-3xl font-semibold text-zinc-400 tabular-nums"
              : "min-w-0 flex-1 truncate text-3xl font-semibold text-zinc-50 tabular-nums"
          }
          aria-live="polite"
        >
          {amount === null ? <span aria-label="No quote yet">0</span> : amount}
        </p>
        {chip}
      </div>
      <div className="mt-2 min-h-5 text-xs text-zinc-400">{footer}</div>
    </div>
  );
}

/** The round arrow between the two boxes. It only switches the side shown; nothing is kept. */
export function FlipButton({ to, symbol }: { to: SwapSide; symbol: string }) {
  return (
    <div className="relative z-10 -my-4 flex justify-center">
      <button
        type="button"
        onClick={() => requestTradeSide(to)}
        aria-label={
          to === "sell"
            ? `Switch to selling ${symbol} for ETH`
            : `Switch to buying ${symbol} with ETH`
        }
        className="border-ink-900 bg-ink-800 hover:bg-ink-700 rounded-xl border-4 p-2 text-zinc-200 hover:text-zinc-50"
      >
        <svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5" fill="none">
          <path
            d="M10 4v12m0 0-4-4m4 4 4-4"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  );
}

const SLIPPAGE_CHOICES = [50, 100, 300] as const;

/** "1%", "0.5%", "2.75%": a slippage in bps as a short percentage, for labels only. */
export function bpsLabel(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/**
 * A percentage typed by the person ("0.5", "2", "2.75") as a whole number of bps in text, or "" when
 * it is not one. The panel's own parser and limits then decide, exactly as for any other value.
 */
export function percentTextToBpsText(text: string): string {
  const m = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return "";
  return String(Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")));
}

/**
 * The slippage setting: a summary line that opens three quick choices and a custom percentage.
 * `value` is the panel's own slippage in whole bps, as text; this only ever hands back bps text.
 */
export function SlippageSetting({
  value,
  onChange,
  minBps,
  maxBps,
  disabled,
}: {
  value: string;
  onChange: (bpsText: string) => void;
  minBps: number;
  maxBps: number;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const panel = useId();
  const n = /^\d{1,5}$/.test(value) ? Number(value) : null;
  const ok = n !== null && n >= minBps && n <= maxBps;
  const choices = SLIPPAGE_CHOICES.filter((c) => c >= minBps && c <= maxBps);
  return (
    <div className="text-xs">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between rounded-lg py-1 text-zinc-400 hover:text-zinc-100 disabled:opacity-60"
      >
        <span>Max slippage</span>
        <span className={ok ? "text-zinc-100" : "text-amber-300"}>
          {ok ? bpsLabel(n) : "Check slippage"} <span aria-hidden="true">{open ? "▴" : "▾"}</span>
        </span>
      </button>
      {open ? (
        <div id={panel} className="border-ink-800 bg-ink-950 mt-2 space-y-2 rounded-xl border p-3">
          <p className="text-zinc-400">
            If the price moves against you by more than this before your swap is included, it is
            cancelled instead of going through. {bpsLabel(minBps)} to {bpsLabel(maxBps)}.
          </p>
          <div className="flex flex-wrap gap-2">
            {choices.map((c) => (
              <button
                key={c}
                type="button"
                disabled={disabled}
                aria-pressed={n === c && custom === ""}
                onClick={() => {
                  setCustom("");
                  onChange(String(c));
                }}
                className={
                  n === c && custom === ""
                    ? "bg-accent rounded-full px-3 py-1.5 font-bold text-zinc-50"
                    : "border-ink-700 hover:bg-ink-800 rounded-full border px-3 py-1.5 text-zinc-200"
                }
              >
                {bpsLabel(c)}
              </button>
            ))}
            <label className="border-ink-700 flex items-center gap-1 rounded-full border px-3 py-1 text-zinc-400">
              <span className="sr-only">Custom slippage (%)</span>
              <input
                className="w-12 bg-transparent text-right text-zinc-100 tabular-nums focus:outline-none"
                inputMode="decimal"
                autoComplete="off"
                placeholder="Custom"
                value={custom}
                disabled={disabled}
                onChange={(e) => {
                  setCustom(e.target.value);
                  onChange(percentTextToBpsText(e.target.value));
                }}
                aria-invalid={custom !== "" && !ok}
              />
              <span aria-hidden="true">%</span>
            </label>
          </div>
          {!ok ? (
            <p className="text-amber-300">
              Choose between {bpsLabel(minBps)} and {bpsLabel(maxBps)}.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** "1 ETH ≈ 12,345.6 TKN": the checked quote's own two amounts as a rate, after tax. */
export function rateText(
  amountIn: bigint,
  amountOut: bigint,
  from: string,
  to: string,
  maxFraction: number,
): string | null {
  if (amountIn <= BigInt(0) || amountOut < BigInt(0)) return null;
  const one = BigInt(10) ** BigInt(18);
  return `1 ${from} ≈ ${formatUnits((amountOut * one) / amountIn, 18, maxFraction)} ${to}`;
}

export type DetailRow = { label: string; value: string; tone?: "warn" };

/** The quote's figures, one per line. */
export function Details({ rows, label }: { rows: DetailRow[]; label: string }) {
  return (
    <dl
      aria-label={label}
      className="border-ink-800 divide-ink-800 divide-y rounded-xl border px-3"
    >
      {rows.map((r) => (
        <div key={r.label} className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="text-xs text-zinc-400">{r.label}</dt>
          <dd
            className={`text-right text-sm break-all tabular-nums ${r.tone === "warn" ? "text-amber-300" : "text-zinc-100"}`}
          >
            {r.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Spinner() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-5 w-5 motion-safe:animate-spin"
      fill="none"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The card's one main button. `busy` shows a spinner and disables it. Disabled, it reads as a
 * plain instruction ("Enter an amount"), never as an action.
 */
export function PrimaryButton({
  children,
  onClick,
  type = "button",
  disabled,
  busy,
  describedBy,
}: {
  children: ReactNode;
  onClick?: () => void;
  type?: "button" | "submit";
  disabled?: boolean;
  busy?: boolean;
  describedBy?: string;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      aria-describedby={describedBy}
      className="bg-accent disabled:bg-ink-800 flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-4 text-base font-bold text-zinc-50 hover:brightness-110 disabled:cursor-not-allowed disabled:text-zinc-400 disabled:hover:brightness-100"
    >
      {busy ? <Spinner /> : null}
      {children}
    </button>
  );
}

/** A quieter button for the card's second actions ("Use full balance", "Revoke"). */
export const secondaryButton =
  "rounded-xl border border-ink-600 bg-ink-850 px-3 py-2 text-sm font-semibold text-zinc-100 hover:border-accent/60 disabled:cursor-not-allowed disabled:opacity-50";

export type StepState = "done" | "current" | "todo";

/** The sell's numbered steps, each with one plain sentence about what it does. */
export function StepList({
  steps,
}: {
  steps: { title: string; detail: string; state: StepState }[];
}) {
  return (
    <ol aria-label="Steps to sell" className="space-y-2">
      {steps.map((s, i) => (
        <li
          key={s.title}
          aria-current={s.state === "current" ? "step" : undefined}
          className={
            s.state === "current"
              ? "border-pop/60 bg-pop/5 flex gap-3 rounded-xl border p-3"
              : "border-ink-800 flex gap-3 rounded-xl border p-3"
          }
        >
          <span
            aria-hidden="true"
            className={
              s.state === "done"
                ? "bg-accent flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-zinc-50"
                : s.state === "current"
                  ? "bg-accent flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-zinc-50"
                  : "bg-ink-800 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-zinc-400"
            }
          >
            {s.state === "done" ? "✓" : i + 1}
          </span>
          <div className="min-w-0 space-y-0.5">
            <p
              className={
                s.state === "todo"
                  ? "text-sm font-semibold text-zinc-400"
                  : "text-sm font-semibold text-zinc-100"
              }
            >
              {s.title}
              <span className="sr-only">
                {s.state === "done" ? " (done)" : s.state === "current" ? " (next)" : " (to do)"}
              </span>
            </p>
            <p className="text-xs text-zinc-400">{s.detail}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

const TONE: Record<"info" | "pending" | "success" | "warn" | "error", string> = {
  info: "border-ink-700 bg-ink-950/60 text-zinc-200",
  pending: "border-sky-800/70 bg-sky-950/30 text-sky-100",
  success: "border-emerald-700/70 bg-emerald-950/40 text-emerald-100",
  warn: "border-amber-700/70 bg-amber-950/30 text-amber-100",
  error: "border-red-800/70 bg-red-950/40 text-red-100",
};

/** A status box: what is happening now, or how the last step ended. */
export function StatusBox({
  tone,
  title,
  children,
}: {
  tone: keyof typeof TONE;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div role="status" className={`space-y-1 rounded-xl border p-3 ${TONE[tone]}`}>
      <p className="flex items-center gap-2 text-sm font-semibold">
        {tone === "pending" ? <Spinner /> : null}
        {title}
      </p>
      {children ? <div className="space-y-1 text-xs opacity-90">{children}</div> : null}
    </div>
  );
}

/** A transaction hash, in full: a person may need to look it up. */
export function TxLine({ hash, block }: { hash: string; block?: number | null }) {
  return (
    <p className="font-mono text-xs break-all text-zinc-400">
      Transaction {hash}
      {block !== undefined ? `, block ${block ?? "unknown"}` : ""}.
    </p>
  );
}

/** A folded section for detail most people need only now and then. */
export function Fold({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="group border-ink-800 rounded-xl border">
      <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-xs font-medium text-zinc-300 hover:text-zinc-50">
        {summary}
        <span aria-hidden="true" className="text-zinc-400 group-open:rotate-180">
          ▾
        </span>
      </summary>
      <div className="space-y-2 px-3 pb-3">{children}</div>
    </details>
  );
}
