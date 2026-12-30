import { safeExternalUrl } from "@/lib/safe-url";
import { sanitizeDisplayText } from "@/lib/sanitize";
import { LAUNCH_LIMITS, type LaunchConcept, type LaunchDraft } from "./types";

/**
 * Validation shared by the launch page and the server. The server always validates again: nothing
 * the browser sends is trusted.
 */

/**
 * Tickers and names a meme launch may not take, because a buyer could mistake it for the real
 * asset or for a platform. Not a complete list of every brand: a person still reviews every draft.
 */
const RESERVED = new Set([
  "ETH",
  "WETH",
  "BTC",
  "WBTC",
  "CBBTC",
  "USDC",
  "USDT",
  "DAI",
  "EURC",
  "CBETH",
  "STETH",
  "WSTETH",
  "BASE",
  "CLANKER",
  "CLANK",
  "UNI",
  "UNISWAP",
  "COINBASE",
  "BNB",
  "SOL",
  "AERO",
  "DEGEN",
  "OP",
  "ARB",
  "LINK",
  "PEPE",
  "DOGE",
  "SHIB",
  "TRUMP",
  "MELANIA",
  "VIRTUAL",
  "ZORA",
  "FARCASTER",
]);

export function cleanSymbol(input: unknown): string {
  if (typeof input !== "string") return "";
  return input
    .normalize("NFKC")
    .replace(/^\$+/, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, LAUNCH_LIMITS.symbolMax);
}

export function cleanName(input: unknown): string {
  return sanitizeDisplayText(input, LAUNCH_LIMITS.nameMax).replace(/\s+/g, " ").trim();
}

/** Plain text, no links: a description may not carry an address a buyer would follow. */
export function cleanDescription(input: unknown): string {
  return sanitizeDisplayText(input, LAUNCH_LIMITS.descriptionMax)
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isReserved(nameOrSymbol: string): boolean {
  const key = nameOrSymbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return RESERVED.has(key);
}

export type DraftProblem =
  | "name"
  | "symbol"
  | "reserved"
  | "description"
  | "image"
  | "website"
  | "x"
  | "telegram"
  | "github"
  | "tax";

const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/;

/** Decoded size of a base64 data URL, or null when it is not an allowed image data URL. */
export function imageDataUrlBytes(url: string): number | null {
  const m = IMAGE_DATA_URL.exec(url);
  if (!m) return null;
  const b64 = m[2];
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return (b64.length * 3) / 4 - pad;
}

/** A social or site link: https only, with an expected host for X, Telegram and GitHub. */
function cleanLink(input: unknown, hosts: readonly string[] | null): string | null | false {
  if (typeof input !== "string" || input.trim() === "") return null;
  const url = safeExternalUrl(input.trim());
  if (!url || !url.startsWith("https://")) return false;
  if (hosts) {
    const host = new URL(url).hostname.toLowerCase();
    if (!hosts.includes(host)) return false;
  }
  return url;
}

export interface CheckedDraft {
  name: string;
  symbol: string;
  description: string;
  imageDataUrl: string | null;
  website: string | null;
  x: string | null;
  telegram: string | null;
  github: string | null;
  buyTaxPercent: number;
  sellTaxPercent: number;
}

export function checkDraft(
  raw: Partial<Record<keyof LaunchDraft, unknown>>,
): { ok: true; draft: CheckedDraft } | { ok: false; problem: DraftProblem } {
  const name = cleanName(raw.name);
  if (name.length < 1 || name.length > LAUNCH_LIMITS.nameMax) return { ok: false, problem: "name" };
  const symbol = cleanSymbol(raw.symbol);
  if (
    symbol.length < LAUNCH_LIMITS.symbolMin ||
    typeof raw.symbol !== "string" ||
    cleanSymbol(raw.symbol) !== raw.symbol.replace(/^\$+/, "").toUpperCase()
  ) {
    return { ok: false, problem: "symbol" };
  }
  if (isReserved(name) || isReserved(symbol)) return { ok: false, problem: "reserved" };
  const description = cleanDescription(raw.description);
  if (description.length > LAUNCH_LIMITS.descriptionMax)
    return { ok: false, problem: "description" };
  let imageDataUrl: string | null = null;
  if (raw.imageDataUrl !== null && raw.imageDataUrl !== undefined && raw.imageDataUrl !== "") {
    if (typeof raw.imageDataUrl !== "string") return { ok: false, problem: "image" };
    const bytes = imageDataUrlBytes(raw.imageDataUrl);
    if (bytes === null || bytes < 64 || bytes > LAUNCH_LIMITS.imageMaxBytes) {
      return { ok: false, problem: "image" };
    }
    imageDataUrl = raw.imageDataUrl;
  }
  const website = cleanLink(raw.website, null);
  if (website === false) return { ok: false, problem: "website" };
  const x = cleanLink(raw.x, ["x.com", "www.x.com", "twitter.com", "www.twitter.com"]);
  if (x === false) return { ok: false, problem: "x" };
  const telegram = cleanLink(raw.telegram, ["t.me", "telegram.me"]);
  if (telegram === false) return { ok: false, problem: "telegram" };
  const github = cleanLink(raw.github, ["github.com", "www.github.com"]);
  if (github === false) return { ok: false, problem: "github" };
  const tax = (v: unknown) =>
    typeof v === "number" &&
    Number.isInteger(v) &&
    v >= LAUNCH_LIMITS.taxMinPercent &&
    v <= LAUNCH_LIMITS.taxMaxPercent;
  if (!tax(raw.buyTaxPercent) || !tax(raw.sellTaxPercent)) return { ok: false, problem: "tax" };
  return {
    ok: true,
    draft: {
      name,
      symbol,
      description,
      imageDataUrl,
      website,
      x,
      telegram,
      github,
      buyTaxPercent: raw.buyTaxPercent as number,
      sellTaxPercent: raw.sellTaxPercent as number,
    },
  };
}

/** Clean an AI concept into display-safe text; null if it cannot be used at all. */
export function cleanConcept(raw: unknown): LaunchConcept | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const name = cleanName(r.name);
  const symbol = cleanSymbol(r.symbol);
  const description = cleanDescription(r.description);
  const tagline = cleanDescription(r.tagline).slice(0, 120);
  const logoPrompt = sanitizeDisplayText(r.logoPrompt, 400).trim();
  const vibes = Array.isArray(r.vibes)
    ? r.vibes
        .map((v) => sanitizeDisplayText(v, 20).trim().toLowerCase())
        .filter((v) => v.length > 0)
        .slice(0, 4)
    : [];
  if (!name || symbol.length < LAUNCH_LIMITS.symbolMin || !description || !logoPrompt) return null;
  if (isReserved(name) || isReserved(symbol)) return null;
  return { name, symbol, description, tagline, logoPrompt, vibes };
}
