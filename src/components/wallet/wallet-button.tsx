"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { EXPLORER_LINK_PROPS, EXPLORER_NAME, explorerAddressUrl } from "@/lib/explorer";
import { shortAddress } from "@/lib/format";
import { NOTICE_TEXT, type WalletSnapshot } from "@/lib/wallet/controller";
import { isOnFork } from "@/lib/wallet/fork-chain";
import { OPEN_WALLET_EVENT } from "@/components/token/swap-ui";
import { useForkChainId, useMainnetTrading } from "./fork-mode";
import { useWallet } from "./wallet-context";
import { walletAppLinks } from "@/lib/wallet/open-in-app";

const button =
  "rounded-lg border border-ink-600 bg-ink-850 px-3 py-1.5 text-sm text-zinc-100 hover:border-accent/60 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50";
/** The header trigger: a bright call to action until connected, then a quiet address chip. */
const triggerIdle =
  "rounded-lg bg-accent px-3.5 py-2 text-sm font-bold text-zinc-50 hover:brightness-110";
const triggerConnected =
  "rounded-lg border border-ink-600 bg-ink-850 px-3 py-2 text-sm text-zinc-100 hover:border-accent/60";

/** What the header button says. The network is words, never colour alone. */
function networkLabel(s: WalletSnapshot, forkChainId: number | null): string {
  if (s.network === "base") return "Base";
  if (isOnFork(s.chainId, forkChainId)) return `Local fork (chain ${s.chainId})`;
  if (s.network === "other") return `Wrong network (chain ${s.chainId})`;
  return "Network not reported";
}

function ConnectedPanel({ snapshot }: { snapshot: WalletSnapshot }) {
  const { controller } = useWallet();
  const forkChainId = useForkChainId();
  const onFork = isOnFork(snapshot.chainId, forkChainId);
  const href = snapshot.account ? explorerAddressUrl(snapshot.account) : null;
  return (
    <div className="space-y-3">
      <p className="text-xs text-zinc-400">Connected with {snapshot.wallet?.name}</p>
      <p className="font-mono text-sm break-all text-zinc-100">
        {href ? (
          <a href={href} {...EXPLORER_LINK_PROPS} className="underline">
            {snapshot.account}
            <span className="sr-only"> (opens {EXPLORER_NAME} in a new tab)</span>
          </a>
        ) : (
          snapshot.account
        )}
      </p>
      <p className="text-sm">
        <span className="text-zinc-400">Network: </span>
        <span
          className={snapshot.network === "base" || onFork ? "text-zinc-100" : "text-amber-300"}
        >
          {networkLabel(snapshot, forkChainId)}
        </span>
      </p>
      {snapshot.network !== "base" ? (
        <div className="space-y-2">
          <p className="text-xs text-zinc-400">
            {onFork
              ? "This is the local test fork this server trades on. Fork buys and sells go only to this network, never to Base. Balances are read on Base only, so switch to Base to see them."
              : forkChainId !== null
                ? `This server trades only on the local test fork (chain ${forkChainId}); balances are read on Base only. Choose one of the two in your wallet. Switching to Base asks your wallet, which shows its own prompt.`
                : "Bodycount works with Base only. Switching asks your wallet, which shows its own prompt."}
          </p>
          <button
            type="button"
            className={button}
            disabled={snapshot.switching}
            onClick={() => void controller.switchToBase()}
          >
            {snapshot.switching ? "Waiting for your wallet…" : "Switch to Base"}
          </button>
        </div>
      ) : null}
      <div className="border-ink-800 space-y-2 border-t pt-3">
        <button type="button" className={button} onClick={() => controller.disconnect()}>
          Disconnect
        </button>
        <p className="text-xs text-zinc-400">
          Disconnect only removes the wallet from Bodycount for this visit. It does not revoke the
          permission you gave: do that in your wallet&apos;s connected-sites settings.
        </p>
      </div>
    </div>
  );
}

/**
 * Phone browsers (Safari, Chrome) have no wallet inside them, so the wallet can't be reached from
 * here. Each button opens this same page inside the wallet app's own browser, where connecting
 * works. Plain links to the wallet makers' documented addresses; nothing is sent.
 */
const noSubscribe = () => () => {};

function OpenInWalletApp() {
  // The current page, read in the browser; the server render (and first paint) uses the home page.
  const path = useSyncExternalStore(
    noSubscribe,
    () => `${window.location.pathname}${window.location.search}`,
    () => "/",
  );
  const origin = useSyncExternalStore(
    noSubscribe,
    () => window.location.origin,
    () => null,
  );
  return (
    <div className="border-ink-800 bg-ink-900/60 space-y-3 rounded-xl border p-3">
      <p className="text-sm font-semibold text-zinc-100">No wallet in this browser</p>
      <p className="text-sm text-zinc-300">
        Safari and Chrome on a phone can&apos;t reach your wallet app. Tap your wallet and this same
        page opens inside it, ready to connect.
      </p>
      <ul className="space-y-2" aria-label="Open this page in a wallet app">
        {walletAppLinks(path, origin).map((w) => (
          <li key={w.id}>
            <a href={w.href} className={`${button} block w-full text-left`}>
              Open in {w.name}
            </a>
          </li>
        ))}
      </ul>
      <p className="text-xs text-zinc-400">
        Not installed? The link takes you to the wallet&apos;s own download page. On a computer, use
        a browser wallet extension instead.
      </p>
    </div>
  );
}

function DisconnectedPanel({ snapshot }: { snapshot: WalletSnapshot }) {
  const { controller } = useWallet();
  const forkChainId = useForkChainId();
  const mainnetTrading = useMainnetTrading();
  const connecting = snapshot.phase === "connecting";
  return (
    <div className="space-y-3">
      {forkChainId === null && mainnetTrading ? (
        <p className="text-xs text-zinc-400">
          Live on Base. Bodycount AI asks your wallet for your address and network, and reads
          balances on Base. It asks your wallet to send something only when you drop a coin or claim
          your cut, and your wallet shows each request first: nothing is sent until you confirm it
          there. Buying and selling happen on Uniswap, not here. It never asks you to sign a
          message. Your connection is not stored: reloading the page disconnects.
        </p>
      ) : forkChainId === null ? (
        <p className="text-xs text-zinc-400">
          Read-only. Bodycount only asks your wallet for your address and network, and reads
          balances on Base. It never asks you to sign, approve or send anything: buying and selling
          are switched off on this server. Your connection is not stored: reloading the page
          disconnects.
        </p>
      ) : (
        <p className="text-xs text-zinc-400">
          Local fork test mode. Bodycount asks your wallet for your address and network, and reads
          balances on Base. On a token page, the buy and sell panels can ask your wallet to send a
          transaction to the local fork (chain {forkChainId}) only, never to Base; your wallet shows
          each request first. Use a test account. It never asks you to sign a message. Your
          connection is not stored: reloading the page disconnects.
        </p>
      )}
      {connecting ? (
        <div className="space-y-2" role="status">
          <p className="text-sm text-zinc-100">Waiting for {snapshot.wallet?.name}…</p>
          <p className="text-xs text-zinc-400">Check your wallet for a request.</p>
          <button type="button" className={button} onClick={() => controller.disconnect()}>
            Cancel
          </button>
        </div>
      ) : snapshot.wallets.length > 0 ? (
        <ul className="space-y-2" aria-label="Wallets found in this browser">
          {snapshot.wallets.map((w) => (
            <li key={w.id}>
              <button
                type="button"
                className={`${button} w-full text-left`}
                onClick={() => void controller.connect(w.id)}
              >
                Connect {w.name}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <OpenInWalletApp />
      )}
    </div>
  );
}

/**
 * The header's wallet control: a button that opens a small panel. Everything here is client-only
 * and starts disconnected; nothing asks the wallet for anything until the user presses a connect
 * button.
 */
export function WalletButton() {
  const { snapshot, controller } = useWallet();
  const forkChainId = useForkChainId();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  // The swap card's "Connect wallet" button asks for this panel; it only opens it.
  useEffect(() => {
    function onOpen() {
      setOpen(true);
      trigger.current?.scrollIntoView({ block: "nearest" });
      trigger.current?.focus();
    }
    window.addEventListener(OPEN_WALLET_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_WALLET_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    controller.refresh();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const onPointer = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open, controller]);

  const connected = snapshot.phase === "connected" && snapshot.account;
  const onFork = isOnFork(snapshot.chainId, forkChainId);
  const wrong = connected && snapshot.network !== "base" && !onFork;
  const label = connected ? shortAddress(snapshot.account!) : "Connect wallet";

  return (
    <div ref={root} className="relative">
      <button
        ref={trigger}
        type="button"
        className={`${connected ? triggerConnected : triggerIdle} flex items-center gap-2`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        {connected ? (
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${wrong ? "bg-amber-400" : "bg-emerald-400"}`}
          />
        ) : null}
        <span className={connected ? "font-mono" : undefined}>{label}</span>
        {connected ? (
          <span className={`text-xs ${wrong ? "text-amber-300" : "text-zinc-400"}`}>
            {snapshot.network === "base" ? "Base" : onFork ? "Local fork" : "Wrong network"}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          id={panelId}
          className="border-ink-700 bg-ink-900 absolute top-full right-0 z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border p-4 shadow-2xl shadow-black/60"
        >
          {snapshot.notice ? (
            <p
              role="alert"
              className="mb-3 rounded-lg border border-red-900/60 bg-red-950/30 p-2 text-xs text-red-300"
            >
              {NOTICE_TEXT[snapshot.notice]}
            </p>
          ) : null}
          {connected ? (
            <ConnectedPanel snapshot={snapshot} />
          ) : (
            <DisconnectedPanel snapshot={snapshot} />
          )}
        </div>
      ) : null}
    </div>
  );
}
