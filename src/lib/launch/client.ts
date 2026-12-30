import {
  CREATE_LAUNCH_SELECTOR,
  CREATOR_SHARE_PERCENT,
  MAX_LAUNCH_VALUE_WEI,
  PINNED_FACTORY_ADDRESS,
  PLATFORM_FEE_RECIPIENT,
  PLATFORM_FEE_SHARE_PERCENT,
} from "./pinned";
import { LAUNCH_LIMITS, type LaunchConcept, type LaunchDraft, type PreparedLaunch } from "./types";
import { imageDataUrlBytes } from "./draft";

/**
 * Browser calls to this app's own launch and creator APIs (same origin only), and the checks the
 * page runs on what comes back before anything reaches a wallet.
 */

export type ApiOutcome<T> = { ok: true; data: T } | { ok: false; error: string; detail?: string };

async function call<T>(path: string, init: RequestInit): Promise<ApiOutcome<T>> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, credentials: "same-origin", cache: "no-store" });
  } catch {
    return { ok: false, error: "network" };
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const j = (json ?? {}) as {
    data?: unknown;
    error?: unknown;
    detail?: unknown;
    problem?: unknown;
  };
  if (!res.ok || j.data === undefined) {
    const error = typeof j.error === "string" ? j.error : `http_${res.status}`;
    const detail =
      typeof j.detail === "string"
        ? j.detail
        : typeof j.problem === "string"
          ? j.problem
          : undefined;
    return { ok: false, error, detail };
  }
  return { ok: true, data: j.data as T };
}

const post = (body: unknown, signal?: AbortSignal): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
  signal,
});

export const fetchConcept = (idea: string, signal?: AbortSignal) =>
  call<LaunchConcept>("/api/launch/concept", post({ idea }, signal));

export const fetchLogo = (prompt: string, signal?: AbortSignal) =>
  call<{ dataUrl: string }>("/api/launch/logo", post({ prompt }, signal));

export const requestPreparedLaunch = (creator: string, draft: LaunchDraft, signal?: AbortSignal) =>
  call<unknown>("/api/launch/prepare", post({ creator, draft }, signal));

export type LaunchTxState =
  | { status: "unknown" }
  | { status: "pending" }
  | { status: "reverted"; block: string }
  | { status: "not_ours" }
  | { status: "launched"; block: string; token: `0x${string}` | null }
  | { status: "claimed"; block: string };

export const fetchLaunchStatus = (
  hash: string,
  account: string,
  kind: "launch" | "claim",
  signal?: AbortSignal,
) =>
  call<LaunchTxState>(
    `/api/launch/status?hash=${encodeURIComponent(hash)}&account=${encodeURIComponent(account)}&kind=${kind}`,
    { method: "GET", signal },
  );

export interface Claimable {
  wei: string;
  block: { number: string; timestamp: number };
  claimEnabled: boolean;
}

export const fetchClaimable = (address: string, signal?: AbortSignal) =>
  call<Claimable>(`/api/creator/claimable?address=${encodeURIComponent(address)}`, {
    method: "GET",
    signal,
  });

const HEX = /^0x[0-9a-f]*$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;

/**
 * The page's own check of a prepared launch: the shape, the pinned factory, `createLaunch`, a fee
 * within the cap, a deadline ahead, and the server's verified facts equal to what the person
 * reviewed. The wallet module checks the calldata words again before sending.
 */
export function parsePreparedLaunch(
  value: unknown,
  want: { creator: string; draft: LaunchDraft; chainId: number; nowSeconds: number },
): PreparedLaunch | null {
  if (!value || typeof value !== "object") return null;
  const v = value as PreparedLaunch;
  if (v.status !== "prepared" || (v.network !== "fork" && v.network !== "base")) return null;
  if (v.chainId !== want.chainId || (v.network === "base") !== (v.chainId === 8453)) return null;
  const c = v.call;
  if (
    !c ||
    c.to !== PINNED_FACTORY_ADDRESS ||
    !HEX.test(c.data) ||
    !c.data.startsWith(CREATE_LAUNCH_SELECTOR)
  ) {
    return null;
  }
  if (typeof c.value !== "string" || !/^0x[0-9a-f]{1,64}$/.test(c.value)) return null;
  const wei = BigInt(c.value);
  if (wei > MAX_LAUNCH_VALUE_WEI) return null;
  if (typeof v.expectedAddress !== "string" || !ADDRESS.test(v.expectedAddress)) return null;
  if (!Number.isSafeInteger(v.deadline) || v.deadline <= want.nowSeconds + 60) return null;
  const f = v.verified;
  if (
    !f ||
    f.creator !== want.creator.toLowerCase() ||
    f.name !== want.draft.name ||
    f.symbol !== want.draft.symbol ||
    f.quote !== "ETH" ||
    f.buyTaxPercent !== want.draft.buyTaxPercent ||
    f.sellTaxPercent !== want.draft.sellTaxPercent ||
    f.feesPayCreator !== true ||
    f.creatorSharePercent !== CREATOR_SHARE_PERCENT ||
    f.platformFeePercent !== PLATFORM_FEE_SHARE_PERCENT ||
    f.platformFeeRecipient !== PLATFORM_FEE_RECIPIENT ||
    f.launchFeeWei !== wei.toString() ||
    f.launchFeeCheckedOnChain !== true
  ) {
    return null;
  }
  return v;
}

/**
 * Shrink a picture to a square of at most 512 px and below Clanker's 1 MB, as WebP (or JPEG where
 * the browser cannot write WebP). Animated GIFs lose their animation. Null when it cannot be read.
 */
export async function shrinkImage(source: Blob | string): Promise<string | null> {
  try {
    // A data URL, never a blob: URL (the page's CSP allows data: images only).
    const url = typeof source === "string" ? source : await readAsDataUrl(source);
    if (!url) return null;
    const img = new Image();
    img.decoding = "async";
    const loaded = new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("unreadable"));
    });
    img.src = url;
    await loaded;
    const side = Math.min(512, Math.max(img.naturalWidth, img.naturalHeight));
    if (!side) return null;
    const canvas = document.createElement("canvas");
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    // Cover-fit into the square.
    const scale = Math.max(side / img.naturalWidth, side / img.naturalHeight);
    const w = img.naturalWidth * scale;
    const h = img.naturalHeight * scale;
    ctx.drawImage(img, (side - w) / 2, (side - h) / 2, w, h);
    for (const [type, quality] of [
      ["image/webp", 0.9],
      ["image/webp", 0.75],
      ["image/jpeg", 0.85],
      ["image/jpeg", 0.65],
    ] as const) {
      const out = canvas.toDataURL(type, quality);
      const bytes = imageDataUrlBytes(out);
      if (bytes !== null && bytes <= LAUNCH_LIMITS.imageMaxBytes) return out;
    }
    return null;
  } catch {
    return null;
  }
}

function readAsDataUrl(blob: Blob): Promise<string | null> {
  if (blob.size > 15_000_000) return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}
