"use client";

import { useState } from "react";
import { requestSolanaSetup, waitForSolanaTx } from "@/lib/solana-wallet/api";
import { SolanaSendError } from "@/lib/solana-wallet/standard";
import { SMASH_EDGE } from "@/components/lineup/poster-style";
import { SolanaWalletButton, useSolanaWallet } from "./solana-wallet";

type Made = { feeBps: number; address: string };

/** About what each template costs the owner: its account's rent on Solana, plus a tiny fee. */
const SOL_PER_TEMPLATE = 0.0031;

/**
 * The owner's Solana setup: the owner's own fee wallet creates Bodycount AI's launch templates on
 * Meteora, one per trading fee a launcher can pick, with that wallet as the one that collects the
 * 20%. They come one transaction at a time (Solana's size limit fits two templates in one), each
 * confirmed in the wallet before the next is built. Afterwards the addresses go into the site's
 * settings. Templates already made on this visit are kept if a later step is declined or fails.
 */
export function SolanaSetupPanel() {
  const { snapshot, store } = useSolanaWallet();
  const account = snapshot.account?.address ?? null;
  const [note, setNote] = useState<string | null>(null);
  const [made, setMade] = useState<Made[]>([]);
  const [finished, setFinished] = useState(false);
  const [busy, setBusy] = useState(false);

  async function setup() {
    if (!account) return;
    setBusy(true);
    const done: Made[] = [...made];
    for (let step = 1; ; step++) {
      setNote("Building the setup…");
      const r = await requestSolanaSetup(
        account,
        done.map((d) => d.feeBps),
      );
      if (!r.ok) {
        setBusy(false);
        if (r.error === "already_set_up" && done.length > 0) {
          setFinished(true);
          setNote(null);
        } else
          setNote(
            r.error === "not_owner"
              ? "This isn't the fee wallet in Bodycount's settings. Connect that wallet instead."
              : r.error === "already_set_up"
                ? "Setup is already done."
                : "Setup couldn't be built just now. Try again in a moment.",
          );
        return;
      }
      const tx = r.data.transaction;
      const total = Math.ceil((done.length + tx.templates.length + r.data.remaining) / 2);
      const fees = tx.templates.map((t) => `${t.feeBps / 100}%`).join(" and ");
      setNote(
        `Confirm ${step} of about ${total} in your wallet: the ${fees} fee template${tx.templates.length === 1 ? "" : "s"}, ` +
          `about ${(tx.templates.length * SOL_PER_TEMPLATE).toFixed(4)} SOL of Solana's own fees.`,
      );
      let sig: string;
      try {
        sig = await store.signAndSend(tx.transaction);
      } catch (e) {
        setBusy(false);
        setNote(
          e instanceof SolanaSendError && e.kind === "rejected"
            ? "You declined it. Nothing more was sent."
            : "Bodycount can't tell whether it was sent. Check your wallet's activity first.",
        );
        return;
      }
      setNote("Sent. Waiting for Solana…");
      const end = await waitForSolanaTx(sig);
      if (end !== "confirmed") {
        setBusy(false);
        setNote(
          end === "failed"
            ? "That one failed on Solana. Only its network fee was spent. Tap the button to try again."
            : "Bodycount can't tell yet whether it went through. Check your wallet's activity.",
        );
        return;
      }
      done.push(...tx.templates);
      setMade([...done]);
      if (r.data.remaining === 0) break;
    }
    setBusy(false);
    setFinished(true);
    setNote(null);
  }

  const settings = made.map((m) => `${m.feeBps}:${m.address}`).join(",");

  return (
    <section className="bg-accent space-y-4 p-5 sm:p-6">
      <SolanaWalletButton />
      {account && !finished ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void setup()}
          className={`bg-ink-950 font-display w-full px-4 py-3.5 text-2xl tracking-wide text-zinc-50 uppercase disabled:opacity-60 ${SMASH_EDGE}`}
        >
          Set up Solana launches
        </button>
      ) : null}
      {note ? <p className="text-sm font-semibold text-zinc-50">{note}</p> : null}
      {made.length > 0 ? (
        <div className="bg-ink-950 space-y-2 rounded-2xl p-4 text-zinc-50">
          <p className="font-display text-2xl tracking-wide uppercase">
            {finished ? "Setup done" : "Made so far"}
          </p>
          <ul className="space-y-1 text-sm">
            {made.map((m) => (
              <li key={m.address}>
                <span className="font-semibold">{m.feeBps / 100}% fee:</span>{" "}
                <span className="font-mono break-all">{m.address}</span>
              </li>
            ))}
          </ul>
          <p className="text-sm">For the site&apos;s settings, all in one line:</p>
          <p className="font-mono text-sm break-all select-all">{settings}</p>
          <p className="text-xs text-zinc-300">
            These are public, not secret. Put them in the site&apos;s settings to open Solana
            launches.
          </p>
        </div>
      ) : null}
    </section>
  );
}
