"use client";

import { useCallback, useEffect, useState } from "react";
import { SMASH_EDGE } from "@/components/lineup/poster-style";
import { WalletButton } from "@/components/wallet/wallet-button";
import { useWallet } from "@/components/wallet/wallet-context";
import { formatEthWei } from "@/lib/eth";
import { fetchClaimable, fetchLaunchStatus, type Claimable } from "@/lib/launch/client";
import { BuySendError } from "@/lib/wallet/controller";

type Mode = { network: "fork" | "base"; chainId: number } | null;

type Read =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "read"; value: Claimable; account: string }
  | { kind: "failed" };

type Claim =
  | { kind: "none" }
  | { kind: "confirming" }
  | { kind: "submitted"; hash: `0x${string}` }
  | { kind: "claimed"; hash: `0x${string}` }
  | { kind: "reverted" }
  | { kind: "unknown"; hash: `0x${string}` | null }
  | { kind: "note"; text: string };

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * The connected wallet's claimable ETH, read on-chain from Clanker's v5 fee escrow, and the claim.
 * The claim pays the escrow's ETH balance for this wallet (all v5 tokens) to this wallet only:
 * the wallet module builds the call itself and sends it at most once, never again on its own.
 */
export function ClaimPanel({ mode }: { mode: Mode }) {
  const { snapshot, controller } = useWallet();
  const account =
    snapshot.phase === "connected" && snapshot.account ? snapshot.account.toLowerCase() : null;
  const onChain =
    account !== null &&
    mode !== null &&
    snapshot.phase === "connected" &&
    snapshot.chainId === String(mode.chainId) &&
    (snapshot.network === "base") === (mode.network === "base");
  const [read, setRead] = useState<Read>({ kind: "idle" });
  const [claim, setClaim] = useState<Claim>({ kind: "none" });

  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => {
    setRead({ kind: "loading" });
    setNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!account) return;
    const ctl = new AbortController();
    void (async () => {
      const res = await fetchClaimable(account, ctl.signal);
      if (ctl.signal.aborted) return;
      setRead(res.ok ? { kind: "read", value: res.data, account } : { kind: "failed" });
    })();
    return () => ctl.abort();
  }, [account, nonce]);

  async function startClaim() {
    if (!mode || !account || read.kind !== "read" || read.account !== account) return;
    const session = controller.beginLaunch(mode.network, BigInt(mode.chainId));
    if (!session || session.account.toLowerCase() !== account) {
      setClaim({ kind: "note", text: "Your wallet's account or network changed. Try again." });
      return;
    }
    setClaim({ kind: "confirming" });
    try {
      setClaim({ kind: "submitted", hash: await session.claimFees() });
    } catch (error) {
      if (error instanceof BuySendError && error.kind === "rejected") {
        setClaim({ kind: "note", text: "You declined it in your wallet. Nothing was sent." });
      } else if (error instanceof BuySendError && error.kind === "aborted") {
        setClaim({
          kind: "note",
          text: "Your wallet's network or account changed before it was asked. Nothing was sent.",
        });
      } else {
        setClaim({ kind: "unknown", hash: null });
      }
    }
  }

  // Follow a sent claim until the chain says how it ended. Never resends anything.
  const following = claim.kind === "submitted" ? claim.hash : null;
  useEffect(() => {
    if (!following || !account) return;
    let stop = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stop) return;
      tries += 1;
      const res = await fetchLaunchStatus(following, account, "claim");
      if (stop) return;
      if (res.ok) {
        const s = res.data.status;
        if (s === "claimed") {
          setClaim({ kind: "claimed", hash: following });
          refresh();
          return;
        }
        if (s === "reverted") return setClaim({ kind: "reverted" });
        if (s === "not_ours" || s === "launched")
          return setClaim({ kind: "unknown", hash: following });
      }
      if (tries > 200) return setClaim({ kind: "unknown", hash: following });
      timer = setTimeout(tick, 3000);
    };
    timer = setTimeout(tick, 1500);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [following, account, refresh]);

  const busy = claim.kind === "confirming" || claim.kind === "submitted";
  const value = read.kind === "read" && read.account === account ? read.value : null;
  const hasFees = value !== null && BigInt(value.wei) > BigInt(0);

  return (
    <section
      aria-labelledby="claim-heading"
      className="border-accent bg-ink-900 space-y-4 border-t-4 p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="claim-heading"
            className="font-display text-3xl leading-none tracking-wide text-zinc-50 uppercase"
          >
            Ready to claim
          </h2>
          {!account ? (
            <p className="mt-1 text-sm text-zinc-400">Connect your wallet to see your fees.</p>
          ) : read.kind !== "failed" && !value ? (
            <p className="mt-1 text-sm text-zinc-400">Reading Base…</p>
          ) : read.kind === "failed" ? (
            <p className="mt-1 text-sm text-zinc-300">
              Base could not be read in a way we could check just now, so no figure is shown.{" "}
              <button type="button" className="underline" onClick={refresh}>
                Try again
              </button>
            </p>
          ) : value ? (
            <>
              <p className="font-display text-pop mt-2 text-6xl leading-none tabular-nums">
                {formatEthWei(value.wei)} ETH
              </p>
              <p className="mt-1 text-xs text-zinc-400">
                Verified on-chain: Clanker&apos;s fee escrow balance for {short(account)}, read from
                Base at block {value.block.number}. It covers all your Clanker v5 tokens.
              </p>
            </>
          ) : null}
        </div>
        {!account ? <WalletButton /> : null}
      </div>

      {account && value ? (
        mode === null || !value.claimEnabled ? (
          <p className="text-sm text-zinc-400">
            Claiming isn&apos;t switched on for this site yet.
          </p>
        ) : !onChain ? (
          <p className="text-sm text-zinc-300">
            Switch your wallet to{" "}
            {mode.network === "base" ? "Base" : `the test network (chain ${mode.chainId})`} to
            claim.
          </p>
        ) : claim.kind === "claimed" ? null : (
          <button
            type="button"
            onClick={startClaim}
            disabled={!hasFees || busy}
            className={`bg-accent hover:bg-accent-deep font-display px-7 py-3 text-xl tracking-wide text-zinc-50 disabled:opacity-60 ${SMASH_EDGE}`}
          >
            {claim.kind === "confirming"
              ? "Confirm it in your wallet…"
              : claim.kind === "submitted"
                ? "Claiming…"
                : hasFees
                  ? `Claim ${formatEthWei(value.wei)} ETH`
                  : "Nothing to claim yet"}
          </button>
        )
      ) : null}

      <div role="status" className="text-sm">
        {claim.kind === "submitted" && (
          <p className="text-zinc-300">
            Sent ({short(claim.hash)}). Waiting for Base to include it…
          </p>
        )}
        {claim.kind === "claimed" && (
          <p className="text-pop">
            Claimed. The ETH is in your wallet (transaction {short(claim.hash)}).
          </p>
        )}
        {claim.kind === "reverted" && (
          <p className="text-pop">The claim failed on-chain (it reverted). Gas was spent.</p>
        )}
        {claim.kind === "unknown" && (
          <p className="text-pop">
            We can&apos;t tell yet whether the claim went through
            {claim.hash ? ` (transaction ${short(claim.hash)})` : ""}. Check your wallet&apos;s
            activity before trying again, so you don&apos;t claim twice for nothing.
          </p>
        )}
        {claim.kind === "note" && <p className="text-pop">{claim.text}</p>}
      </div>
    </section>
  );
}
