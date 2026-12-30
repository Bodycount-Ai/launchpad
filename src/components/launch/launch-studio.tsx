"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useWallet } from "@/components/wallet/wallet-context";
import { formatEthWei } from "@/lib/eth";
import { launchFeeTooHighText } from "@/lib/launch/fee-limit";
import { WalletButton } from "@/components/wallet/wallet-button";
import {
  fetchConcept,
  fetchLaunchStatus,
  fetchLogo,
  parsePreparedLaunch,
  requestPreparedLaunch,
  shrinkImage,
  type LaunchTxState,
} from "@/lib/launch/client";
import { CREATOR_SHARE_PERCENT, PLATFORM_FEE_SHARE_PERCENT } from "@/lib/launch/pinned";
import { checkDraft, cleanSymbol, type DraftProblem } from "@/lib/launch/draft";
import {
  LAUNCH_LIMITS,
  type LaunchConcept,
  type LaunchDraft,
  type PreparedLaunch,
} from "@/lib/launch/types";
import { BuySendError } from "@/lib/wallet/controller";
import { CoinPicture } from "@/components/lineup/poster";
import { NOPE_EDGE, SMASH_EDGE, tickerSize } from "@/components/lineup/poster-style";
import { SolanaLaunchPanel } from "@/components/solana/solana-launch-panel";

type Mode = { network: "fork" | "base"; chainId: number } | null;

const IDEAS = [
  "a frog who only trades after last call",
  'the ex who texts "u up?" at every dip',
  "a walk of shame that pumps by sunrise",
  "a cat who left you on read for a whale",
];

const PROBLEM_TEXT: Record<DraftProblem, string> = {
  name: `Give it a name (up to ${LAUNCH_LIMITS.nameMax} characters).`,
  symbol: `The ticker needs ${LAUNCH_LIMITS.symbolMin} to ${LAUNCH_LIMITS.symbolMax} capital letters or digits.`,
  reserved: "That name or ticker belongs to a well-known coin or platform. Pick an original one.",
  description: `Keep the description under ${LAUNCH_LIMITS.descriptionMax} characters, with no links.`,
  image: "The logo must be a PNG, JPEG, WebP or GIF under 1 MB.",
  website: "The website must be an https link.",
  x: "The X link must be an https link on x.com or twitter.com.",
  telegram: "The Telegram link must be an https link on t.me.",
  github: "The GitHub link must be an https link on github.com.",
  tax: "Buy and sell tax must each be a whole number from 1% to 10%.",
};

const AI_ERROR_TEXT: Record<string, string> = {
  ai_off:
    "The AI agent isn't switched on for this site yet. You can write the details yourself below.",
  ai_unavailable:
    "The AI agent didn't answer just now. Try again in a moment, or write it yourself.",
  ai_unusable: "The AI came back with something unusable. Try again or rephrase the idea.",
  ai_refused: "The AI declined that idea. Try a different one.",
  rate_limited: "That's a lot of ideas at once. Wait a few minutes and try again.",
  network: "Couldn't reach Bodycount. Check your connection.",
  forbidden:
    "Bodycount couldn't accept that request from this page. Reload the page and try again.",
};

/**
 * The AI service refused this site's credentials or account (401, 402 or 403 from the gateway or
 * Cloudflare). Trying again won't help until the site owner sets the service up, so say that instead.
 */
const AI_NOT_SET_UP_TEXT =
  "AI writing isn't available on this site yet. You can write the name, ticker and description yourself below.";

function aiNotSetUp(detail?: string): boolean {
  return typeof detail === "string" && /^(gateway|cloudflare)_40[123](_|$)/.test(detail);
}

/**
 * Cloudflare said too many requests: either its per-minute limit or the free daily allowance,
 * which resets at 00:00 UTC. The reply doesn't reliably say which, so name both.
 */
const AI_LIMIT_TEXT =
  "The AI is busy or today's free AI allowance is used up. It resets at 00:00 UTC. Try again later, or write the details yourself below.";

function aiLimited(detail?: string): boolean {
  return typeof detail === "string" && /^cloudflare_429(_|$)/.test(detail);
}

/** The message for a failed AI call, with the short server code when there is one (no secrets). */
function aiErrorText(error: string, detail?: string): string {
  const text = aiNotSetUp(detail)
    ? AI_NOT_SET_UP_TEXT
    : aiLimited(detail)
      ? AI_LIMIT_TEXT
      : (AI_ERROR_TEXT[error] ?? AI_ERROR_TEXT.ai_unavailable);
  const code =
    detail && /^[a-z0-9_.-]{1,60}$/i.test(detail) ? detail : error in AI_ERROR_TEXT ? null : error;
  return code && /^[a-z0-9_.-]{1,60}$/i.test(code) ? `${text} (code: ${code})` : text;
}

const PREPARE_ERROR_TEXT: Record<string, string> = {
  launches_off:
    "Launching isn't switched on for this site yet. Your draft is ready for when it is.",
  invalid_request: "Something in the draft needs fixing first.",
  clanker_refused: "Clanker declined this launch.",
  clanker_unavailable: "Clanker's launch service didn't answer. Try again in a moment.",
  rate_limited: "Clanker allows 2 launches a minute and 20 a day per wallet. Wait and try again.",
  image_rejected: "Clanker couldn't store that logo. Try another picture.",
  verification_failed:
    "The launch Clanker built didn't match what you reviewed, so Bodycount stopped it. Nothing was sent.",
  network: "Couldn't reach Bodycount. Check your connection.",
};

const EMPTY: LaunchDraft = {
  name: "",
  symbol: "",
  description: "",
  imageDataUrl: null,
  website: "",
  x: "",
  telegram: "",
  github: "",
  buyTaxPercent: 1,
  sellTaxPercent: 1,
};

type Phase =
  | { kind: "edit" }
  | { kind: "preparing" }
  | { kind: "ready"; launch: PreparedLaunch; draft: LaunchDraft }
  | { kind: "confirming"; launch: PreparedLaunch }
  | { kind: "submitted"; launch: PreparedLaunch; hash: `0x${string}`; state: LaunchTxState | null }
  | { kind: "done"; hash: `0x${string}`; token: `0x${string}` | null; launch: PreparedLaunch }
  | { kind: "failed"; message: string }
  | { kind: "unknown"; hash: `0x${string}` | null };

function short(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

export function LaunchStudio({
  mode,
  chain = "base",
  solanaFeeLevels,
}: {
  mode: Mode;
  /** Which chain this page launches on. Solana launches skip tax and use the Solana wallet. */
  chain?: "base" | "solana";
  /** On Solana, the trading fees a launcher can pick, in percent. */
  solanaFeeLevels?: readonly number[];
}) {
  const solana = chain === "solana";
  const [solLocked, setSolLocked] = useState(false);
  const { snapshot, controller } = useWallet();
  const [idea, setIdea] = useState("");
  const [concept, setConcept] = useState<LaunchConcept | null>(null);
  const [draft, setDraft] = useState<LaunchDraft>(EMPTY);
  const [aiBusy, setAiBusy] = useState<"concept" | "logo" | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [logoByAi, setLogoByAi] = useState(false);
  // The details form (name, ticker, logo, socials) shows from the start: hidden behind a button,
  // launchers on a phone scrolled past it to the launch panel and never found the socials.
  const [showForm, setShowForm] = useState(true);
  const [phase, setPhase] = useState<Phase>({ kind: "edit" });
  const [prepareNote, setPrepareNote] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const check = checkDraft(draft);
  const account = snapshot.phase === "connected" ? snapshot.account : null;
  const onChain =
    mode !== null &&
    account !== null &&
    snapshot.chainId === String(mode.chainId) &&
    (snapshot.network === "base") === (mode.network === "base");

  function update<K extends keyof LaunchDraft>(key: K, value: LaunchDraft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
    if (phase.kind === "ready" || phase.kind === "failed") setPhase({ kind: "edit" });
  }

  async function drawLogo(prompt: string) {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setAiBusy("logo");
    const res = await fetchLogo(prompt, ctl.signal);
    if (ctl.signal.aborted) return;
    setAiBusy(null);
    if (!res.ok) {
      setAiNote(aiErrorText(res.error, res.detail));
      return;
    }
    const small = await shrinkImage(res.data.dataUrl);
    if (!small) {
      setAiNote("The logo couldn't be prepared. Try drawing it again or upload your own.");
      return;
    }
    setLogoByAi(true);
    update("imageDataUrl", small);
  }

  async function generate() {
    const text = idea.trim();
    if (text.length < 3) return;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setAiBusy("concept");
    setAiNote(null);
    const res = await fetchConcept(text, ctl.signal);
    if (ctl.signal.aborted) return;
    setAiBusy(null);
    if (!res.ok) {
      setAiNote(aiErrorText(res.error, res.detail));
      if (res.error === "ai_off" || aiNotSetUp(res.detail) || aiLimited(res.detail)) {
        setShowForm(true);
      }
      return;
    }
    const c = res.data;
    setConcept(c);
    setShowForm(true);
    setDraft((d) => ({
      ...d,
      name: c.name,
      symbol: c.symbol,
      description: c.description,
      imageDataUrl: null,
    }));
    setPhase({ kind: "edit" });
    void drawLogo(c.logoPrompt);
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      setAiNote(PROBLEM_TEXT.image);
      return;
    }
    const small = await shrinkImage(file);
    if (!small) {
      setAiNote("That picture couldn't be read. Try a PNG or JPEG.");
      return;
    }
    setLogoByAi(false);
    update("imageDataUrl", small);
  }

  async function prepare() {
    if (!check.ok || !mode || !account) return;
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPrepareNote(null);
    setPhase({ kind: "preparing" });
    const sent: LaunchDraft = {
      ...draft,
      name: check.draft.name,
      symbol: check.draft.symbol,
      description: check.draft.description,
    };
    const res = await requestPreparedLaunch(account, sent, ctl.signal);
    if (ctl.signal.aborted) return;
    if (!res.ok) {
      setPhase({ kind: "edit" });
      if (res.error === "launch_fee_too_high") {
        setPrepareNote(launchFeeTooHighText(res.detail));
        return;
      }
      const extra =
        res.detail && res.error === "clanker_refused" ? ` (${res.detail.replace(/_/g, " ")})` : "";
      setPrepareNote(
        `${PREPARE_ERROR_TEXT[res.error] ?? PREPARE_ERROR_TEXT.clanker_unavailable}${extra}`,
      );
      return;
    }
    const launch = parsePreparedLaunch(res.data, {
      creator: account,
      draft: sent,
      chainId: mode.chainId,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    if (!launch) {
      setPhase({ kind: "edit" });
      setPrepareNote(PREPARE_ERROR_TEXT.verification_failed);
      return;
    }
    setPhase({ kind: "ready", launch, draft: sent });
  }

  async function confirm() {
    if (phase.kind !== "ready" || !mode) return;
    const { launch, draft: reviewed } = phase;
    if (launch.deadline <= Math.floor(Date.now() / 1000) + 60) {
      setPhase({ kind: "edit" });
      setPrepareNote("That launch expired. Review it again to get a fresh one.");
      return;
    }
    const session = controller.beginLaunch(mode.network, BigInt(mode.chainId));
    if (!session || session.account.toLowerCase() !== launch.verified.creator) {
      setPhase({ kind: "edit" });
      setPrepareNote("Your wallet's account or network changed. Review the launch again.");
      return;
    }
    setPhase({ kind: "confirming", launch });
    let hash: `0x${string}`;
    try {
      hash = await session.launch({
        to: launch.call.to,
        value: BigInt(launch.call.value),
        data: launch.call.data,
        buyTaxPercent: reviewed.buyTaxPercent,
        sellTaxPercent: reviewed.sellTaxPercent,
      });
    } catch (error) {
      if (error instanceof BuySendError && error.kind === "rejected") {
        setPhase({ kind: "ready", launch, draft: reviewed });
        setPrepareNote("You declined it in your wallet. Nothing was sent.");
      } else if (error instanceof BuySendError && error.kind === "aborted") {
        setPhase({ kind: "edit" });
        setPrepareNote(
          "Your wallet's network or account changed before it was asked. Nothing was sent.",
        );
      } else {
        setPhase({ kind: "unknown", hash: null });
      }
      return;
    }
    setPhase({ kind: "submitted", launch, hash, state: null });
  }

  // Follow a sent launch until the chain says how it ended. Never resends anything.
  const following = phase.kind === "submitted" ? phase : null;
  useEffect(() => {
    if (!following || !account) return;
    let stop = false;
    let tries = 0;
    const tick = async () => {
      if (stop) return;
      tries += 1;
      const res = await fetchLaunchStatus(following.hash, account, "launch");
      if (stop) return;
      if (res.ok) {
        const s = res.data;
        if (s.status === "launched") {
          setPhase({
            kind: "done",
            hash: following.hash,
            token: s.token,
            launch: following.launch,
          });
          return;
        }
        if (s.status === "reverted") {
          setPhase({
            kind: "failed",
            message:
              "The launch transaction failed on-chain (it reverted). Your launch fee was not spent on a token, but gas was.",
          });
          return;
        }
        if (s.status === "not_ours") {
          setPhase({ kind: "unknown", hash: following.hash });
          return;
        }
        setPhase((p) => (p.kind === "submitted" ? { ...p, state: s } : p));
      }
      if (tries > 200) {
        setPhase({ kind: "unknown", hash: following.hash });
        return;
      }
      setTimeout(tick, 3000);
    };
    const id = setTimeout(tick, 1500);
    return () => {
      stop = true;
      clearTimeout(id);
    };
  }, [following, account]);

  const locked =
    solLocked ||
    phase.kind === "preparing" ||
    phase.kind === "confirming" ||
    phase.kind === "submitted";
  const symbolPreview = cleanSymbol(draft.symbol) || "TICKER";

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-6">
        {/* Step 1: the idea */}
        <section className="bg-accent p-5 sm:p-6">
          <label
            htmlFor="idea"
            className="font-display block text-3xl leading-none tracking-wide text-zinc-50 uppercase"
          >
            1. What&apos;s the meme?
          </label>
          <p className="mt-2 text-sm text-zinc-50/90">
            One line is enough. The weirder the better, as long as it stays out of the bedroom.
          </p>
          <textarea
            id="idea"
            value={idea}
            maxLength={LAUNCH_LIMITS.promptMax}
            onChange={(e) => setIdea(e.target.value)}
            rows={3}
            disabled={locked}
            placeholder="a coin that only shows up after midnight…"
            className="border-ink-950 bg-ink-950 mt-3 w-full resize-none border-2 p-3 text-zinc-100 placeholder:text-zinc-400 focus:border-zinc-50 focus:outline-none"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            {IDEAS.map((i) => (
              <button
                key={i}
                type="button"
                onClick={() => setIdea(i)}
                disabled={locked}
                className="bg-ink-950/25 hover:bg-ink-950/50 rounded-full px-3 py-1 text-xs text-zinc-50"
              >
                {i}
              </button>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={generate}
              disabled={locked || aiBusy !== null || idea.trim().length < 3}
              className={`bg-ink-950 font-display px-7 py-3 text-xl tracking-wide text-zinc-50 hover:bg-zinc-950 disabled:opacity-60 ${SMASH_EDGE}`}
            >
              {aiBusy === "concept" ? "Cooking…" : concept ? "Cook another" : "Generate with AI"}
            </button>
            {!showForm && (
              <button
                type="button"
                onClick={() => setShowForm(true)}
                className="text-sm text-zinc-50 underline hover:text-zinc-200"
              >
                I&apos;ll write it myself
              </button>
            )}
          </div>
          {aiNote && (
            <p role="status" className="mt-3 text-sm font-semibold text-zinc-50">
              {aiNote}
            </p>
          )}
        </section>

        {/* Step 2: the draft */}
        {showForm && (
          <section className="border-accent bg-ink-900 space-y-4 border-t-4 p-5 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-3xl leading-none tracking-wide text-zinc-50 uppercase">
                2. Make it yours
              </h2>
              {concept && (
                <span className="bg-pop/15 text-pop rounded-full px-2.5 py-0.5 text-xs font-semibold">
                  AI draft: edit anything
                </span>
              )}
            </div>
            {concept?.tagline && (
              <p className="text-sm text-zinc-300 italic">“{concept.tagline}”</p>
            )}
            <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
              <div className="space-y-2">
                <div className="border-ink-950 bg-ink-950 ring-accent flex aspect-square w-32 items-center justify-center overflow-hidden rounded-full border-4 ring-4">
                  {draft.imageDataUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={draft.imageDataUrl}
                      alt="Token logo"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="px-2 text-center text-xs text-zinc-400">
                      {aiBusy === "logo" ? "Drawing…" : "No logo yet"}
                    </span>
                  )}
                </div>
                {logoByAi && draft.imageDataUrl && <p className="text-pop text-xs">AI-drawn</p>}
                <div className="flex flex-col gap-1 text-xs">
                  {concept && (
                    <button
                      type="button"
                      onClick={() => drawLogo(concept.logoPrompt)}
                      disabled={locked || aiBusy !== null}
                      className="text-pop text-left underline disabled:opacity-50"
                    >
                      {aiBusy === "logo" ? "Drawing…" : "Redraw"}
                    </button>
                  )}
                  <label className="cursor-pointer text-zinc-300 underline">
                    Upload your own
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="sr-only"
                      disabled={locked}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        // Clear the picker so choosing the same picture again (after Remove) still counts.
                        e.target.value = "";
                        void upload(file);
                      }}
                    />
                  </label>
                  {draft.imageDataUrl && (
                    <button
                      type="button"
                      onClick={() => update("imageDataUrl", null)}
                      disabled={locked}
                      className="text-left text-zinc-400 underline"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
              <div className="space-y-3">
                <Field label="Name" id="name">
                  <input
                    id="name"
                    value={draft.name}
                    maxLength={LAUNCH_LIMITS.nameMax}
                    onChange={(e) => update("name", e.target.value)}
                    disabled={locked}
                    className={input}
                  />
                </Field>
                <Field label="Ticker" id="symbol">
                  <div className="flex items-center">
                    <span className="text-zinc-400">$</span>
                    <input
                      id="symbol"
                      value={draft.symbol}
                      maxLength={LAUNCH_LIMITS.symbolMax}
                      onChange={(e) => update("symbol", cleanSymbol(e.target.value))}
                      disabled={locked}
                      className={input}
                    />
                  </div>
                </Field>
                <Field label="Description" id="description">
                  <textarea
                    id="description"
                    value={draft.description}
                    maxLength={LAUNCH_LIMITS.descriptionMax}
                    rows={3}
                    onChange={(e) => update("description", e.target.value)}
                    disabled={locked}
                    className={`${input} resize-none`}
                  />
                </Field>
              </div>
            </div>
            <details open className="border-ink-800 border-t pt-3">
              <summary className="cursor-pointer text-sm font-semibold text-zinc-200">
                {solana ? "Socials (optional)" : "Socials and taxes (socials optional)"}
              </summary>
              <p className="mt-1 text-xs text-zinc-400">
                {solana
                  ? "Saved into the coin's own metadata, so wallets and Solana sites can show them, and shown on its Bodycount page."
                  : "Sent to Clanker with the launch, so they show wherever the coin is listed."}
              </p>
              <div className={`mt-3 grid gap-3 ${solana ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
                <Field label="Website" id="website">
                  <input
                    id="website"
                    value={draft.website}
                    onChange={(e) => update("website", e.target.value)}
                    disabled={locked}
                    placeholder="https://"
                    className={input}
                  />
                </Field>
                <Field label="X" id="x">
                  <input
                    id="x"
                    value={draft.x}
                    onChange={(e) => update("x", e.target.value)}
                    disabled={locked}
                    placeholder="https://x.com/…"
                    className={input}
                  />
                </Field>
                <Field label="Telegram" id="telegram">
                  <input
                    id="telegram"
                    value={draft.telegram}
                    onChange={(e) => update("telegram", e.target.value)}
                    disabled={locked}
                    placeholder="https://t.me/…"
                    className={input}
                  />
                </Field>
                {solana && (
                  <Field label="GitHub" id="github">
                    <input
                      id="github"
                      value={draft.github}
                      onChange={(e) => update("github", e.target.value)}
                      disabled={locked}
                      placeholder="https://github.com/…"
                      className={input}
                    />
                  </Field>
                )}
                {!solana && (
                  <>
                    <TaxField
                      label="Buy tax"
                      id="buy-tax"
                      value={draft.buyTaxPercent}
                      onChange={(v) => update("buyTaxPercent", v)}
                      disabled={locked}
                    />
                    <TaxField
                      label="Sell tax"
                      id="sell-tax"
                      value={draft.sellTaxPercent}
                      onChange={(v) => update("sellTaxPercent", v)}
                      disabled={locked}
                    />
                  </>
                )}
              </div>
              {!solana && (
                <p className="mt-2 text-xs text-zinc-400">
                  Tax is charged on every buy and sell. Clanker takes 10% of it (at least 0.5% and
                  at most 1% of a trade). Of the rest, {CREATOR_SHARE_PERCENT}% goes to you as
                  creator fees, which you claim on the Creator page, and{" "}
                  {PLATFORM_FEE_SHARE_PERCENT}% is Bodycount&apos;s platform fee. Lower tax is
                  friendlier to traders.
                </p>
              )}
            </details>
            {!check.ok && (draft.name || draft.symbol) && (
              <p className="text-pop text-sm">{PROBLEM_TEXT[check.problem]}</p>
            )}
          </section>
        )}
      </div>

      {/* Step 3: review and launch */}
      <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
        <section className="bg-ink-900 space-y-4 p-5">
          <h2 className="font-display text-3xl leading-none tracking-wide text-zinc-50 uppercase">
            3. Launch
          </h2>
          <div className="bg-accent -mx-5 px-5 pt-5 pb-4">
            <p className="font-display text-xs tracking-[0.2em] text-zinc-50/80 uppercase">
              Next in the Lineup
            </p>
            <div className="mt-3">
              <CoinPicture symbol={symbolPreview} imageUrl={draft.imageDataUrl} />
            </div>
            <p className="mt-4 truncate text-sm font-semibold text-zinc-50">
              {draft.name || "Your token"}
            </p>
            <p
              className={`font-display leading-none tracking-wide break-all text-zinc-50 ${tickerSize(symbolPreview)}`}
            >
              ${symbolPreview}
            </p>
            <p className="mt-2 text-xs text-zinc-50/85">Body count starts at zero. Not for long.</p>
          </div>
          {solana ? (
            <SolanaLaunchPanel
              draft={{
                ...draft,
                name: check.ok ? check.draft.name : draft.name,
                symbol: check.ok ? check.draft.symbol : draft.symbol,
                description: check.ok ? check.draft.description : draft.description,
              }}
              draftOk={check.ok && draft.imageDataUrl !== null}
              onLock={setSolLocked}
              feeLevels={solanaFeeLevels}
            />
          ) : (
            <>
              <ul className="space-y-1 text-xs text-zinc-400">
                <li>Supply: 1,000,000,000, all in one Uniswap v4 pool paired with ETH</li>
                <li>
                  Tax: {draft.buyTaxPercent}% buy, {draft.sellTaxPercent}% sell
                </li>
                <li>
                  Creator fees: {CREATOR_SHARE_PERCENT}% to your wallet,{" "}
                  {PLATFORM_FEE_SHARE_PERCENT}% platform fee to Bodycount
                </li>
              </ul>

              {mode === null ? (
                <p className="border-accent border-l-4 pl-3 text-sm text-zinc-300">
                  Launching isn&apos;t switched on for this site yet. You can still cook up and edit
                  a draft.
                </p>
              ) : !account ? (
                <div className="space-y-2">
                  <p className="text-sm text-zinc-400">Connect a wallet to launch.</p>
                  <WalletButton />
                </div>
              ) : !onChain ? (
                <p className="text-sm text-zinc-300">
                  Switch your wallet to{" "}
                  {mode.network === "base" ? "Base" : `the test network (chain ${mode.chainId})`} to
                  launch.
                </p>
              ) : phase.kind === "edit" || phase.kind === "preparing" ? (
                <button
                  type="button"
                  onClick={prepare}
                  disabled={!check.ok || phase.kind === "preparing"}
                  className={`bg-accent hover:bg-accent-deep font-display w-full px-4 py-3.5 text-2xl tracking-wide text-zinc-50 disabled:opacity-60 ${NOPE_EDGE}`}
                >
                  {phase.kind === "preparing" ? "Checking the launch…" : "Review launch"}
                </button>
              ) : null}

              {prepareNote && (
                <p role="status" className="text-pop text-sm">
                  {prepareNote}
                </p>
              )}

              {(phase.kind === "ready" || phase.kind === "confirming") && (
                <VerifiedFacts launch={phase.launch} />
              )}
              {phase.kind === "ready" && (
                <button
                  type="button"
                  onClick={confirm}
                  className={`bg-accent hover:bg-accent-deep font-display w-full px-4 py-3.5 text-xl tracking-wide text-zinc-50 ${SMASH_EDGE}`}
                >
                  Launch ${phase.launch.verified.symbol} ·{" "}
                  {formatEthWei(phase.launch.verified.launchFeeWei)} ETH fee
                </button>
              )}
              {phase.kind === "confirming" && (
                <p role="status" className="text-sm text-zinc-300">
                  Confirm it in your wallet…
                </p>
              )}
              {phase.kind === "submitted" && (
                <p role="status" className="text-sm text-zinc-300">
                  Sent ({short(phase.hash)}). Waiting for Base to include it…
                </p>
              )}
              {phase.kind === "done" && (
                <div role="status" className="space-y-2">
                  <p className="font-display text-pop text-4xl leading-none tracking-wide">
                    ${phase.launch.verified.symbol} is live
                  </p>
                  {phase.token ? (
                    <Link
                      href={`/token/${phase.token}`}
                      className={`bg-accent font-display block px-4 py-3 text-center text-xl tracking-wide text-zinc-50 ${SMASH_EDGE}`}
                    >
                      Open the token page
                    </Link>
                  ) : (
                    <p className="text-xs text-zinc-400">
                      The launch confirmed, but the token address couldn&apos;t be read from it. It
                      should be {short(phase.launch.expectedAddress)}.
                    </p>
                  )}
                  <Link
                    href="/creator"
                    className="block text-center text-sm text-zinc-300 underline"
                  >
                    Track your creator fees
                  </Link>
                </div>
              )}
              {phase.kind === "failed" && (
                <p role="status" className="text-pop text-sm">
                  {phase.message}
                </p>
              )}
              {phase.kind === "unknown" && (
                <p role="status" className="text-pop text-sm">
                  Your wallet was asked, but Bodycount can&apos;t tell yet whether the launch was
                  sent. Check your wallet&apos;s activity before trying again, so you don&apos;t
                  launch twice.
                </p>
              )}
            </>
          )}
        </section>
        <p className="px-1 text-xs text-zinc-400">
          The AI writes drafts only. Check the name, ticker and logo yourself: you are the creator
          of record.{" "}
          {solana
            ? "Solana launches use Meteora's launch curve; Bodycount builds the transaction and your wallet signs it."
            : "Launches go through Clanker's own launch service."}
        </p>
      </aside>
    </div>
  );
}

const input =
  "border-ink-700 bg-ink-950 focus:border-accent mt-1 w-full rounded-lg border px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-400 focus:outline-none disabled:opacity-60";

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="text-xs font-medium text-zinc-400">
        {label}
      </label>
      {children}
    </div>
  );
}

function TaxField(props: {
  label: string;
  id: string;
  value: number;
  disabled: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <Field label={props.label} id={props.id}>
      <select
        id={props.id}
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(Number(e.target.value))}
        className={input}
      >
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
          <option key={n} value={n}>
            {n}%
          </option>
        ))}
      </select>
    </Field>
  );
}

function VerifiedFacts({ launch }: { launch: PreparedLaunch }) {
  const v = launch.verified;
  const rows: [string, string][] = [
    ["Creator and admin", `You (${short(v.creator)})`],
    ["Creator fees", `${v.creatorSharePercent}% to you`],
    ["Platform fee", `${v.platformFeePercent}% to Bodycount (${short(v.platformFeeRecipient)})`],
    ["Name and ticker", `${v.name} · $${v.symbol}`],
    ["Tax", `${v.buyTaxPercent}% buy · ${v.sellTaxPercent}% sell`],
    ["Paired with", "ETH"],
    ["Clanker launch fee", `${formatEthWei(v.launchFeeWei)} ETH (read from the factory on-chain)`],
    ["Token address", short(launch.expectedAddress)],
    ["Network", launch.network === "base" ? "Base" : `Test fork (chain ${launch.chainId})`],
  ];
  return (
    <div className="border-accent bg-ink-950 border-l-4 p-3">
      <p className="text-pop text-xs font-semibold">Checked against the transaction</p>
      <dl className="mt-2 space-y-1 text-xs">
        {rows.map(([k, val]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt className="text-zinc-400">✓ {k}</dt>
            <dd className="text-right text-zinc-100">{val}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-zinc-400">Plus gas, shown in your wallet.</p>
    </div>
  );
}
