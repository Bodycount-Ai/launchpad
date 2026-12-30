/**
 * Shared shapes of Bodycount's launch flow (browser and server). Everything the AI writes is a
 * draft the person edits; everything under `verified` was decoded from the transaction Clanker
 * prepared and checked against what the person reviewed.
 */

/** Limits from Clanker's launch API (docs.clanker.world, api-reference/public/deployment). */
export const LAUNCH_LIMITS = {
  nameMax: 40, // Clanker allows 100; a ticker card reads better short.
  symbolMin: 2,
  symbolMax: 10, // Clanker allows 30, no spaces.
  descriptionMax: 600, // Clanker allows 1000.
  promptMax: 500,
  imageMaxBytes: 1_000_000, // Clanker: 1 MB decoded.
  taxMinPercent: 1, // Clanker's factory tax policy on 6 Nov 2026: 1% to 10% each side.
  taxMaxPercent: 10,
} as const;

/** What the AI proposes. A draft only: nothing here is launched until the person reviews it. */
export interface LaunchConcept {
  name: string;
  symbol: string;
  description: string;
  tagline: string;
  /** A short prompt for the logo model, written by the text model. */
  logoPrompt: string;
  /** Two to four words the AI chose to describe the vibe. Decoration only. */
  vibes: string[];
}

export interface LaunchDraft {
  name: string;
  symbol: string;
  description: string;
  /** A data URL (png, jpeg, webp or gif) of at most 1 MB, or null for no image. */
  imageDataUrl: string | null;
  website: string;
  x: string;
  telegram: string;
  /** GitHub link. Solana coins only: Clanker's Base launch service takes website, X and Telegram. */
  github: string;
  /** Whole percent, 1 to 10. */
  buyTaxPercent: number;
  sellTaxPercent: number;
}

/** The single transaction the wallet is asked to send, and what it was checked to contain. */
export interface PreparedLaunch {
  status: "prepared";
  network: "fork" | "base";
  chainId: number;
  call: { to: `0x${string}`; value: string; data: `0x${string}` };
  expectedAddress: `0x${string}`;
  /** Unix seconds; the transaction reverts after this, so prepare again. */
  deadline: number;
  verified: {
    creator: `0x${string}`;
    name: string;
    symbol: string;
    quote: "ETH";
    buyTaxPercent: number;
    sellTaxPercent: number;
    /** Every fee slot pays the creator, and the creator slot is the creator's. */
    feesPayCreator: true;
    /** The creator's share of the tax left after Clanker's fee, in percent. */
    creatorSharePercent: number;
    /** Bodycount's platform (integrator) share of that tax, in percent, and who receives it. */
    platformFeePercent: number;
    platformFeeRecipient: `0x${string}`;
    launchFeeWei: string;
    /** Whether the launch fee was also read from the factory on Base and matched. */
    launchFeeCheckedOnChain: boolean;
    imageUrl: string | null;
  };
}

export type LaunchRefusal =
  | "launches_off"
  | "invalid_request"
  | "clanker_refused"
  | "clanker_unavailable"
  | "rate_limited"
  | "image_rejected"
  | "launch_fee_too_high"
  | "verification_failed";
