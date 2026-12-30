"use client";

import Link from "next/link";
import { useState } from "react";
import type { LaunchDraft } from "@/lib/launch/types";
import { solanaExplorerTxUrl } from "@/lib/solana";
import { requestSolanaLaunch, waitForSolanaTx } from "@/lib/solana-wallet/api";
import { SolanaSendError } from "@/lib/solana-wallet/standard";
import { NOPE_EDGE, SMASH_EDGE } from "@/components/lineup/poster-style";
import { SolanaWalletButton, useSolanaWallet } from "./solana-wallet";

/** The terms every Solana launch on Bodycount AI gets, shown before the wallet is asked. */
export function solanaLaunchFacts(feePercent: number): string[] {
  return [
    "Supply: 1,000,000,000 coins on Solana, plain SPL token, mint and update locked for good",
    "Starts at a 25 SOL market cap on Meteora's launch curve",
    "Graduates at 420 SOL into a Meteora pool whose liquidity is locked forever. After graduation every coin trades at that pool's 1% fee",
    `Trading fee on the launch curve: ${feePercent}%, the same for everyone from the very first trade, snipers included. Meteora keeps 20% of it; of the rest, 80% is yours and 20% is Bodycount's`,
    "No tax, no launch fee from Bodycount. Your wallet pays Solana's own costs, about 0.025 SOL",
  ];
}

const ERROR_TEXT: Record<string, string> = {
  solana_off: "Solana launches aren't switched on for this site yet.",
  not_set_up: "Solana launches open once Bodycount's one-time Solana setup is done.",
  storage_off: "Bodycount can't store coin pictures yet, so Solana launches are paused.",
  invalid_request: "Something in the draft needs fixing first.",
  rate_limited: "That's a lot of launches at once. Wait a few minutes and try again.",
  unavailable: "Solana didn't answer just now. Try again in a moment.",
  network: "Couldn't reach Bodycount. Check your connection.",
};

const DETAIL_TEXT: Record<string, string> = {
  name: "On Solana a name can be at most 32 letters.",
  image: "A Solana coin needs a logo. Draw one or upload your own.",
  first_buy: "Your first buy can be 0 to 10 SOL.",
  fee: "That trading fee isn't open yet. Pick another one.",
  reserved: "That name or ticker belongs to a well-known coin. Pick an original one.",
};

type Phase =
  | { kind: "edit" }
  | { kind: "working"; note: string }
  | { kind: "sent"; signature: string; mint: string }
  | { kind: "done"; signature: string; mint: string }
  | { kind: "failed"; message: string }
  | { kind: "unknown"; signature: string | null };

export function SolanaLaunchPanel({
  draft,
  draftOk,
  onLock,
  feeLevels = [1, 2, 3, 4, 5],
}: {
  draft: LaunchDraft;
  draftOk: boolean;
  onLock: (locked: boolean) => void;
  /** The trading fees open for picking, in percent, lowest first. */
  feeLevels?: readonly number[];
}) {
  const { snapshot, store } = useSolanaWallet();
  const [firstBuy, setFirstBuy] = useState("0");
  const [fee, setFee] = useState<number>(feeLevels[0] ?? 1);
  const [phase, setPhase] = useState<Phase>({ kind: "edit" });
  const account = snapshot.account?.address ?? null;
  const sol = Number(firstBuy);
  const solOk = firstBuy.trim() !== "" && Number.isFinite(sol) && sol >= 0 && sol <= 10;

  async function launch() {
    if (!account || !draftOk || !solOk) return;
    onLock(true);
    setPhase({ kind: "working", note: "Saving the logo and building the launch…" });
    const res = await requestSolanaLaunch(account, draft, sol, Math.round(fee * 100));
    if (!res.ok) {
      onLock(false);
      setPhase({
        kind: "failed",
        message:
          (res.detail && DETAIL_TEXT[res.detail]) ??
          ERROR_TEXT[res.error] ??
          ERROR_TEXT.unavailable,
      });
      return;
    }
    setPhase({ kind: "working", note: "Confirm it in your wallet…" });
    let signature: string;
    try {
      signature = await store.signAndSend(res.data.transaction);
    } catch (e) {
      onLock(false);
      if (e instanceof SolanaSendError && e.kind === "rejected") {
        setPhase({ kind: "failed", message: "You declined it in your wallet. Nothing was sent." });
      } else {
        setPhase({ kind: "unknown", signature: null });
      }
      return;
    }
    setPhase({ kind: "sent", signature, mint: res.data.mint });
    const end = await waitForSolanaTx(signature);
    onLock(false);
    if (end === "confirmed") setPhase({ kind: "done", signature, mint: res.data.mint });
    else if (end === "failed")
      setPhase({
        kind: "failed",
        message: "The launch failed on Solana. No coin was made; only the network fee was spent.",
      });
    else setPhase({ kind: "unknown", signature });
  }

  return (
    <div className="space-y-3">
      <fieldset>
        <legend className="text-xs font-medium text-zinc-400">
          Trading fee, your pick. Fixed from the first trade.
        </legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {feeLevels.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={fee === f}
              disabled={phase.kind === "working" || phase.kind === "sent"}
              onClick={() => setFee(f)}
              className={`font-display min-w-12 rounded-lg border px-3 py-1.5 text-lg tracking-wide disabled:opacity-60 ${
                fee === f
                  ? "bg-accent border-accent text-zinc-50"
                  : "border-ink-700 bg-ink-950 hover:border-accent/60 text-zinc-200"
              }`}
            >
              {f}%
            </button>
          ))}
        </div>
      </fieldset>
      <ul className="space-y-1 text-xs text-zinc-400">
        {solanaLaunchFacts(fee).map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      <div>
        <label htmlFor="first-buy" className="text-xs font-medium text-zinc-400">
          Your first buy, in SOL (optional, 0 to 10)
        </label>
        <input
          id="first-buy"
          inputMode="decimal"
          value={firstBuy}
          onChange={(e) => setFirstBuy(e.target.value.replace(/[^0-9.]/g, ""))}
          disabled={phase.kind === "working" || phase.kind === "sent"}
          className="border-ink-700 bg-ink-950 focus:border-accent mt-1 w-full rounded-lg border px-3 py-2 text-sm text-zinc-100 focus:outline-none"
        />
        <p className="mt-1 text-xs text-zinc-400">
          Bought in the same transaction as the launch, before anyone else can, at your {fee}% fee.
        </p>
      </div>
      {!account ? (
        <div className="space-y-2">
          <p className="text-sm text-zinc-400">Connect a Solana wallet to launch.</p>
          <SolanaWalletButton />
        </div>
      ) : phase.kind === "edit" || phase.kind === "failed" ? (
        <button
          type="button"
          onClick={launch}
          disabled={!draftOk || !solOk}
          className={`bg-accent hover:bg-accent-deep font-display w-full px-4 py-3.5 text-2xl tracking-wide text-zinc-50 disabled:opacity-60 ${NOPE_EDGE}`}
        >
          Launch ${draft.symbol || "TICKER"} on Solana
        </button>
      ) : null}
      {phase.kind === "working" && (
        <p role="status" className="text-sm text-zinc-300">
          {phase.note}
        </p>
      )}
      {phase.kind === "sent" && (
        <p role="status" className="text-sm text-zinc-300">
          Sent. Waiting for Solana to confirm it…
        </p>
      )}
      {phase.kind === "failed" && (
        <p role="status" className="text-pop text-sm">
          {phase.message}
        </p>
      )}
      {phase.kind === "done" && (
        <div role="status" className="space-y-2">
          <p className="font-display text-pop text-4xl leading-none tracking-wide">
            ${draft.symbol} is live on Solana
          </p>
          <Link
            href={`/token/${phase.mint}`}
            className={`bg-accent font-display block px-4 py-3 text-center text-xl tracking-wide text-zinc-50 ${SMASH_EDGE}`}
          >
            Open the coin page
          </Link>
          <Link href="/creator" className="block text-center text-sm text-zinc-300 underline">
            Track your creator fees
          </Link>
        </div>
      )}
      {phase.kind === "unknown" && (
        <p role="status" className="text-pop text-sm">
          Your wallet was asked, but Bodycount can&apos;t tell yet whether the launch went through.
          Check your wallet&apos;s activity
          {phase.signature && solanaExplorerTxUrl(phase.signature) ? (
            <>
              {" "}
              or{" "}
              <a
                href={solanaExplorerTxUrl(phase.signature)!}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                Solscan
              </a>
            </>
          ) : null}{" "}
          before trying again, so you don&apos;t launch twice.
        </p>
      )}
    </div>
  );
}
