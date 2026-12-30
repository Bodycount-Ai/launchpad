import "server-only";

import { z } from "zod";
import type { CheckedDraft } from "@/lib/launch/draft";
import type { LaunchRefusal, PreparedLaunch } from "@/lib/launch/types";
import {
  CREATOR_SHARE_PERCENT,
  PLATFORM_FEE_RECIPIENT,
  PLATFORM_FEE_SHARE_PERCENT,
} from "@/lib/launch/pinned";
import { LAUNCH_SOURCE } from "@/lib/site";
import { CLANKER_ORIGIN } from "@/server/providers/clanker/http";
import { getBuyMode, getNativeLaunchFee } from "@/server/trade";
import { checkLaunchCall, MAX_LAUNCH_FEE_WEI, withPlatformFee } from "@/server/trade/launch-verify";

/**
 * Asks Clanker's public launch API to build the launch transaction (POST /api/launches/prepare,
 * docs.clanker.world api-reference/public/deployment), then checks every field of it against what
 * the person reviewed before the browser may hand it to a wallet. Clanker's answer is untrusted.
 *
 * Unverified until a live run: the API's host (assumed to be the same host as Clanker's token API)
 * and the units of `buyFee` / `sellFee` (whole percent, from the docs' "1-10" bounds). A wrong
 * assumption fails closed: the decoded tax rates must match what the person chose.
 */
const PREPARE_URL = `${CLANKER_ORIGIN}/api/launches/prepare`;
const SOURCE = LAUNCH_SOURCE;
const HEX = /^0x[0-9a-fA-F]*$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const answer = z.object({
  chainId: z.number().int(),
  creator: z.string().regex(ADDRESS),
  expectedAddress: z.string().regex(ADDRESS),
  deadline: z.union([z.number(), z.string()]).optional(),
  calls: z
    .array(
      z.object({
        to: z.string().regex(ADDRESS),
        value: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/),
        data: z.string().regex(HEX).max(40_000),
      }),
    )
    .length(1),
});

export type PrepareResult =
  | { ok: true; launch: PreparedLaunch }
  | { ok: false; refusal: LaunchRefusal; detail?: string; retryAfter?: number };

export async function prepareLaunch(
  creator: `0x${string}`,
  draft: CheckedDraft,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<PrepareResult> {
  const mode = getBuyMode();
  if (!mode) return { ok: false, refusal: "launches_off" };

  const body: Record<string, unknown> = {
    chainId: 8453,
    creator,
    name: draft.name,
    symbol: draft.symbol,
    description: draft.description || undefined,
    website: draft.website ?? undefined,
    x: draft.x ?? undefined,
    telegram: draft.telegram ?? undefined,
    buyFee: draft.buyTaxPercent,
    sellFee: draft.sellTaxPercent,
    source: SOURCE,
  };
  if (draft.imageDataUrl) body.imageBase64 = draft.imageDataUrl;

  let res: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    res = await fetchImpl(PREPARE_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "user-agent": "Bodycount/0.1",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    return { ok: false, refusal: "clanker_unavailable" };
  } finally {
    clearTimeout(timer);
  }

  let json: unknown = null;
  try {
    const text = await res.text();
    if (text.length > 200_000) return { ok: false, refusal: "clanker_unavailable" };
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const code = String((json as { error?: unknown } | null)?.error ?? "").slice(0, 40);
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after"));
      return { ok: false, refusal: "rate_limited", retryAfter: Number.isFinite(ra) ? ra : 60 };
    }
    if (res.status === 422) return { ok: false, refusal: "image_rejected" };
    if (res.status === 400 || res.status === 409) {
      return {
        ok: false,
        refusal: "clanker_refused",
        detail: /^[a-z_]+$/.test(code) ? code : undefined,
      };
    }
    return { ok: false, refusal: "clanker_unavailable" };
  }

  const parsed = answer.safeParse(json);
  if (!parsed.success) return { ok: false, refusal: "verification_failed", detail: "shape" };
  const a = parsed.data;
  if (a.chainId !== 8453) return { ok: false, refusal: "verification_failed", detail: "chain" };
  if (a.creator.toLowerCase() !== creator.toLowerCase()) {
    return { ok: false, refusal: "verification_failed", detail: "creator" };
  }
  const call = a.calls[0];
  const value = BigInt(call.value);
  if (value > MAX_LAUNCH_FEE_WEI) {
    // Blocked, never sent: show the fee required. Prefer the factory's own on-chain figure.
    const required = await getNativeLaunchFee();
    const wei = required.status === "read" && required.value > value ? required.value : value;
    return { ok: false, refusal: "launch_fee_too_high", detail: wei.toString() };
  }
  const want = {
    creator,
    name: draft.name,
    symbol: draft.symbol,
    buyTaxPercent: draft.buyTaxPercent,
    sellTaxPercent: draft.sellTaxPercent,
    nowSeconds: Math.floor(now() / 1000),
  };
  // Clanker's answer first, exactly as its API documents it (100% creator share, no integrator).
  const first = checkLaunchCall({ to: call.to, value, data: call.data }, want);
  if (!first.ok) return { ok: false, refusal: "verification_failed", detail: first.problem };
  // Then Bodycount's platform fee, added here and checked again as the transaction the wallet sends.
  const data = withPlatformFee(call.data);
  if (!data) return { ok: false, refusal: "verification_failed", detail: "platform_fee" };
  const check = checkLaunchCall({ to: call.to, value, data }, { ...want, platformFee: true });
  if (!check.ok) return { ok: false, refusal: "verification_failed", detail: check.problem };

  // The value must be the factory's own launch fee, read from the chain the wallet will send on.
  const fee = await getNativeLaunchFee();
  if (fee.status !== "read")
    return { ok: false, refusal: "verification_failed", detail: "fee_unreadable" };
  if (fee.value !== value) return { ok: false, refusal: "verification_failed", detail: "fee" };

  return {
    ok: true,
    launch: {
      status: "prepared",
      network: mode.network,
      chainId: mode.chainId,
      call: {
        to: call.to.toLowerCase() as `0x${string}`,
        value: `0x${value.toString(16)}`,
        data,
      },
      expectedAddress: a.expectedAddress.toLowerCase() as `0x${string}`,
      deadline: check.deadline,
      verified: {
        creator: creator.toLowerCase() as `0x${string}`,
        name: draft.name,
        symbol: draft.symbol,
        quote: "ETH",
        buyTaxPercent: draft.buyTaxPercent,
        sellTaxPercent: draft.sellTaxPercent,
        feesPayCreator: true,
        creatorSharePercent: CREATOR_SHARE_PERCENT,
        platformFeePercent: PLATFORM_FEE_SHARE_PERCENT,
        platformFeeRecipient: PLATFORM_FEE_RECIPIENT,
        launchFeeWei: value.toString(),
        launchFeeCheckedOnChain: true,
        imageUrl: check.imageUrl,
      },
    },
  };
}
