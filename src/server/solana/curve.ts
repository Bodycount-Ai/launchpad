import "server-only";
import {
  ActivationType,
  BaseFeeMode,
  buildCurveWithMarketCap,
  CollectFeeMode,
  MigrationFeeOption,
  MigrationOption,
  TokenAuthorityOption,
  TokenDecimal,
  TokenType,
  type ConfigParameters,
} from "@meteora-ag/dynamic-bonding-curve-sdk";

/**
 * Bodycount AI's Solana launch templates (Meteora Dynamic Bonding Curve configs). A template fixes
 * its trading fee, so there is one template per fee level the launcher can pick (1% to 5%), all
 * made by the owner's setup and otherwise identical. Their numbers are the product's promise:
 *
 * - 1,000,000,000 coins, 6 decimals, plain SPL token, mint and update authority burned.
 * - Starts at a 25 SOL market cap and graduates at 420 SOL into a Meteora DAMM v2 pool.
 * - Trading fee: Meteora keeps its protocol share (20% of the fee, set by the program). Of the
 *   rest, 80% goes to the coin's creator and 20% to Bodycount AI's fee wallet, like on Base.
 * - Trading fee: the launcher picks 1%, 2%, 3%, 4% or 5% (1% if they pick nothing). It is fixed
 *   from the very first trade: no higher fee for early buyers, and no extra fee when the market is
 *   busy (Meteora's dynamic fee is off), so snipers can buy at the same fee as everyone.
 * - No pool creation fee and no migration fee for creators.
 * - At graduation all liquidity is locked for good: 80% in the creator's locked position, 20% in
 *   Bodycount AI's. Nobody can pull it.
 */
export const BODYCOUNT_SOLANA_TERMS = {
  totalSupply: 1_000_000_000,
  initialMarketCapSol: 25,
  graduationMarketCapSol: 420,
  creatorFeePercent: 80,
  platformFeePercent: 20,
  /** The fee a launcher gets when they pick none. */
  floorFeeBps: 100,
  lockedLiquidityCreatorPercent: 80,
  lockedLiquidityPlatformPercent: 20,
} as const;

/** The trading fees a launcher can pick, in basis points (100 = 1%). */
export const SOLANA_FEE_LEVELS_BPS = [100, 200, 300, 400, 500] as const;
export type SolanaFeeBps = (typeof SOLANA_FEE_LEVELS_BPS)[number];

export function isSolanaFeeBps(v: unknown): v is SolanaFeeBps {
  return typeof v === "number" && (SOLANA_FEE_LEVELS_BPS as readonly number[]).includes(v);
}

/** The launch template for one fee level: that fee, flat, from the first trade on. */
export function bodycountCurve(feeBps: SolanaFeeBps = 100): ConfigParameters {
  const t = BODYCOUNT_SOLANA_TERMS;
  return buildCurveWithMarketCap({
    token: {
      tokenType: TokenType.SPLToken,
      tokenBaseDecimal: TokenDecimal.SIX,
      tokenQuoteDecimal: TokenDecimal.NINE,
      tokenAuthorityOption: TokenAuthorityOption.Immutable,
      totalTokenSupply: t.totalSupply,
      leftover: 0,
    },
    fee: {
      baseFeeParams: {
        baseFeeMode: BaseFeeMode.FeeSchedulerLinear,
        feeSchedulerParam: {
          startingFeeBps: feeBps,
          endingFeeBps: feeBps,
          numberOfPeriod: 0,
          totalDuration: 0,
        },
      },
      dynamicFeeEnabled: false,
      collectFeeMode: CollectFeeMode.QuoteToken,
      creatorTradingFeePercentage: t.creatorFeePercent,
      poolCreationFee: 0,
      enableFirstSwapWithMinFee: false,
    },
    migration: {
      migrationOption: MigrationOption.MET_DAMM_V2,
      migrationFeeOption: MigrationFeeOption.FixedBps100,
      migrationFee: { feePercentage: 0, creatorFeePercentage: 0 },
    },
    liquidityDistribution: {
      partnerLiquidityPercentage: 0,
      partnerPermanentLockedLiquidityPercentage: t.lockedLiquidityPlatformPercent,
      creatorLiquidityPercentage: 0,
      creatorPermanentLockedLiquidityPercentage: t.lockedLiquidityCreatorPercent,
    },
    lockedVesting: {
      totalLockedVestingAmount: 0,
      numberOfVestingPeriod: 0,
      cliffUnlockAmount: 0,
      totalVestingDuration: 0,
      cliffDurationFromMigrationTime: 0,
    },
    activationType: ActivationType.Timestamp,
    initialMarketCap: t.initialMarketCapSol,
    migrationMarketCap: t.graduationMarketCapSol,
  });
}
