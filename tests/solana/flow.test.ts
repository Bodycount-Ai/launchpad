// @vitest-environment node
import {
  deriveDbcPoolAuthority,
  DynamicBondingCurveClient,
  getCurrentPoint,
  NATIVE_MINT,
  SwapMode,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { lamports, type Address, type KeyPairSigner } from "@solana/kit";
import type { LiteSVM } from "litesvm";
import { beforeAll, describe, expect, test } from "vitest";
import { BODYCOUNT_SOLANA_TERMS, SOLANA_FEE_LEVELS_BPS } from "@/server/solana/curve";
import {
  buildClaimTransaction,
  buildLaunchTransaction,
  buildSetupTransaction,
  buildSetupTransactions,
  MAX_TRANSACTION_BYTES,
} from "@/server/solana/tx";
import {
  advance,
  bankRpc,
  fundedWallet,
  LAMPORTS_PER_SOL,
  lifetime,
  newBank,
  sendInstructions,
  walletSignAndSend,
} from "./bank";
import { createDammV2MigrationConfig } from "./damm-config";
import { countSolanaHolders, getSolanaCoin, listSolanaCoins } from "@/server/solana/reads";

/**
 * The whole Solana money flow on a local copy of Solana running Meteora's real programs:
 * owner setup, a launch with the creator's first buy, outside trades, the 80/20 fee split,
 * both claims, and graduation into a locked DAMM v2 pool.
 */
describe("Bodycount AI on Solana, end to end", { timeout: 120_000 }, () => {
  let svm: LiteSVM;
  let owner: KeyPairSigner;
  let creator: KeyPairSigner;
  let trader: KeyPairSigner;
  let config: Address;
  let mint: Address;
  let pool: Address;
  let client: DynamicBondingCurveClient;

  async function buy(who: KeyPairSigner, sol: bigint) {
    const { instructions } = await client.pool.swap({
      pool,
      owner: who,
      payer: who,
      amountIn: sol,
      minimumAmountOut: 0n,
      swapBaseForQuote: false,
      referralTokenAccount: null,
    });
    await sendInstructions(svm, instructions, who);
  }

  async function tokenBalance(owner: Address): Promise<bigint> {
    const [ata] = await findAssociatedTokenPda({
      owner,
      mint,
      tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });
    const acct = svm.getAccount(ata);
    if (!acct.exists) return 0n;
    return new DataView(acct.data.buffer, acct.data.byteOffset).getBigUint64(64, true);
  }

  beforeAll(async () => {
    svm = newBank();
    owner = await fundedWallet(svm, 5n);
    creator = await fundedWallet(svm, 10n);
    trader = await fundedWallet(svm, 1000n);
    client = new DynamicBondingCurveClient(bankRpc(svm));
  });

  test("the owner's one-time setup makes the template with the owner as fee claimer", async () => {
    const before = svm.getBalance(owner.address)!;
    const setup = await buildSetupTransaction(bankRpc(svm), lifetime(svm), owner.address, {
      name: "Bodycount AI",
      website: "https://www.bodycountai.lol",
      logo: "https://www.bodycountai.lol/apple-icon.png",
    });
    await walletSignAndSend(svm, owner, setup.transaction);
    config = setup.config;
    const state = (await client.state.getPoolConfig(config))!;
    expect(state.feeClaimer).toBe(owner.address);
    expect(state.leftoverReceiver).toBe(owner.address);
    expect(state.creatorTradingFeePercentage).toBe(BODYCOUNT_SOLANA_TERMS.creatorFeePercent);
    expect(state.quoteMint).toBe(NATIVE_MINT);
    expect(state.poolCreationFee).toBe(0n);
    const spent = before - svm.getBalance(owner.address)!;
    console.log(`setup cost ${Number(spent) / 1e9} SOL`);
    expect(spent).toBeLessThan(LAMPORTS_PER_SOL / 10n);
  });

  test("a creator launches a coin with a 1 SOL first buy, signed only in their wallet", async () => {
    const before = svm.getBalance(creator.address)!;
    const launch = await buildLaunchTransaction(bankRpc(svm), lifetime(svm), {
      config,
      creator: creator.address,
      name: "Door Stays Open",
      symbol: "DOOR",
      uri: "https://www.bodycountai.lol/meta/door.json",
      firstBuyLamports: LAMPORTS_PER_SOL,
      firstBuyMinimumOut: 1n,
    });
    await walletSignAndSend(svm, creator, launch.transaction);
    mint = launch.mint;
    pool = launch.pool;
    const p = await client.state.getPool(pool);
    expect(p?.poolState.creator).toBe(creator.address);
    expect(p?.poolState.baseMint).toBe(mint);
    expect(await tokenBalance(creator.address)).toBeGreaterThan(0n);
    const spent = before - svm.getBalance(creator.address)!;
    console.log(`launch with 1 SOL first buy cost ${Number(spent) / 1e9} SOL in total`);
    expect(spent).toBeLessThan((LAMPORTS_PER_SOL * 11n) / 10n);
  });

  test("the new coin reads back from Solana with its name, price and a body count of one", async () => {
    const coins = await listSolanaCoins(bankRpc(svm), config);
    expect(coins).toHaveLength(1);
    const [coin] = coins;
    expect(coin).toMatchObject({
      mint,
      pool,
      creator: creator.address,
      name: "Door Stays Open",
      symbol: "DOOR",
    });
    expect(coin.uri).toBe("https://www.bodycountai.lol/meta/door.json");
    expect(coin.graduated).toBe(false);
    expect(coin.launchedAt).toBe(Number(svm.getClock().unixTimestamp));
    // The creator's 1 SOL buy moved the price up from the 25 SOL starting market cap.
    expect(coin.marketCapSol).toBeGreaterThan(25);
    expect(coin.marketCapSol).toBeLessThan(40);
    expect(coin.progressPercent).toBeGreaterThan(0);
    expect(await countSolanaHolders(bankRpc(svm), mint)).toBe(1);
  });

  test("a coin on someone else's Meteora template never shows up as a Bodycount coin", async () => {
    const stranger = await fundedWallet(svm, 10n);
    const other = await buildSetupTransaction(bankRpc(svm), lifetime(svm), stranger.address, {
      name: "Other",
      website: "https://example.com",
      logo: "https://example.com/logo.png",
    });
    await walletSignAndSend(svm, stranger, other.transaction);
    const launch = await buildLaunchTransaction(bankRpc(svm), lifetime(svm), {
      config: other.config,
      creator: stranger.address,
      name: "Not Ours",
      symbol: "NOPE",
      uri: "https://example.com/n.json",
      firstBuyLamports: 0n,
      firstBuyMinimumOut: 0n,
    });
    await walletSignAndSend(svm, stranger, launch.transaction);
    expect((await listSolanaCoins(bankRpc(svm), config)).map((c) => c.symbol)).toEqual(["DOOR"]);
    expect(await getSolanaCoin(bankRpc(svm), config, launch.mint)).toBeNull();
    expect((await getSolanaCoin(bankRpc(svm), config, mint))?.symbol).toBe("DOOR");
  });

  async function feeOf(who: KeyPairSigner, sol: bigint): Promise<bigint> {
    const b = (await client.state.getPool(pool))!.poolState;
    await buy(who, sol);
    const a = (await client.state.getPool(pool))!.poolState;
    return (
      a.partnerQuoteFee +
      a.creatorQuoteFee +
      a.protocolQuoteFee -
      (b.partnerQuoteFee + b.creatorQuoteFee + b.protocolQuoteFee)
    );
  }

  test("the fee is fixed: a sniper in the first second pays the same 1% as a later buyer", async () => {
    const early = await feeOf(trader, LAMPORTS_PER_SOL);
    advance(svm, 600n);
    const late = await feeOf(trader, LAMPORTS_PER_SOL);
    console.log(`fee per 1 SOL buy: first second ${early}, ten minutes later ${late} lamports`);
    // 1% of 1 SOL, give or take Meteora's rounding.
    for (const f of [early, late]) {
      expect(f).toBeGreaterThanOrEqual(9_900_000n);
      expect(f).toBeLessThanOrEqual(10_100_000n);
    }
  });

  test("a second wallet buying makes the body count two", async () => {
    expect(await countSolanaHolders(bankRpc(svm), mint)).toBe(2);
  });

  test("fees split 80% creator, 20% Bodycount AI after Meteora's share", async () => {
    const { poolState } = (await client.state.getPool(pool))!;
    const total = poolState.partnerQuoteFee + poolState.creatorQuoteFee;
    const platformShare = Number((poolState.partnerQuoteFee * 10_000n) / total) / 100;
    expect(platformShare).toBeGreaterThanOrEqual(19.9);
    expect(platformShare).toBeLessThanOrEqual(20.1);
    expect(poolState.protocolQuoteFee).toBeGreaterThan(0n);
  });

  test("only the owner can claim the platform share, and it lands in the owner's wallet", async () => {
    const owed = (await client.state.getPool(pool))!.poolState.partnerQuoteFee;
    const wrong = await buildClaimTransaction(
      bankRpc(svm),
      lifetime(svm),
      pool,
      creator.address,
      "platform",
    );
    await expect(walletSignAndSend(svm, creator, wrong.transaction)).rejects.toThrow();

    const before = svm.getBalance(owner.address)!;
    const claim = await buildClaimTransaction(
      bankRpc(svm),
      lifetime(svm),
      pool,
      owner.address,
      "platform",
    );
    await walletSignAndSend(svm, owner, claim.transaction);
    const gained = svm.getBalance(owner.address)! - before;
    expect((await client.state.getPool(pool))!.poolState.partnerQuoteFee).toBe(0n);
    // The claim pays the fee less the network fee and tip (well under 0.001 SOL).
    console.log(`platform claim: owed ${owed}, wallet gained ${gained} lamports`);
    // The wallet pays the network fee and tip, and rent for any token account it lacks (under 0.003 SOL).
    expect(gained).toBeGreaterThan(owed - 3_000_000n);
    expect(gained).toBeLessThanOrEqual(owed + 3_000_000n);
  });

  test("only the creator can claim the creator share", async () => {
    const owed = (await client.state.getPool(pool))!.poolState.creatorQuoteFee;
    const wrong = await buildClaimTransaction(
      bankRpc(svm),
      lifetime(svm),
      pool,
      owner.address,
      "creator",
    );
    await expect(walletSignAndSend(svm, owner, wrong.transaction)).rejects.toThrow();

    const before = svm.getBalance(creator.address)!;
    const claim = await buildClaimTransaction(
      bankRpc(svm),
      lifetime(svm),
      pool,
      creator.address,
      "creator",
    );
    await walletSignAndSend(svm, creator, claim.transaction);
    expect((await client.state.getPool(pool))!.poolState.creatorQuoteFee).toBe(0n);
    const gained = svm.getBalance(creator.address)! - before;
    console.log(`creator claim: owed ${owed}, wallet gained ${gained} lamports`);
    expect(gained).toBeGreaterThan(owed - 3_000_000n);
  });

  test("the coin graduates at its threshold into a DAMM v2 pool", async () => {
    const cfg = (await client.state.getPoolConfig(config))!;
    const reserve = (await client.state.getPool(pool))!.poolState.quoteReserve;
    console.log(
      `graduation threshold ${Number(cfg.migrationQuoteThreshold) / 1e9} SOL in the curve`,
    );
    const { instructions: fill } = await client.pool.swap2({
      pool,
      owner: trader,
      payer: trader,
      swapBaseForQuote: false,
      swapMode: SwapMode.PartialFill,
      amountIn: cfg.migrationQuoteThreshold - reserve + 5n * LAMPORTS_PER_SOL,
      minimumAmountOut: 0n,
      referralTokenAccount: null,
    });
    await sendInstructions(svm, fill, trader);
    const filled = (await client.state.getPool(pool))!.poolState;
    expect(filled.quoteReserve >= cfg.migrationQuoteThreshold).toBe(true);

    const admin = await fundedWallet(svm, 5n);
    svm.airdrop(await deriveDbcPoolAuthority(), lamports(LAMPORTS_PER_SOL));
    const dammConfig = await createDammV2MigrationConfig(svm, admin);
    const anyone = await fundedWallet(svm, 5n);
    const { instructions } = await client.migration.migrateToDammV2({
      pool,
      dammConfig,
      payer: anyone,
    });
    await sendInstructions(svm, instructions, anyone);
    expect((await client.state.getPool(pool))!.poolState.isMigrated).toBe(1);

    const coin = (await getSolanaCoin(bankRpc(svm), config, mint, dammConfig))!;
    expect(coin.graduated).toBe(true);
    expect(coin.progressPercent).toBe(100);
    console.log(`market cap after graduation ${coin.marketCapSol?.toFixed(1)} SOL`);
    // Graduation is set at a 420 SOL market cap; the DAMM v2 price read lands close to it.
    expect(coin.marketCapSol).toBeGreaterThan(350);
    expect(coin.marketCapSol).toBeLessThan(500);
    // The graduated pool's vault is not a person: still the creator and the trader.
    expect(await countSolanaHolders(bankRpc(svm), mint)).toBe(2);
    void getCurrentPoint;
  });
});

/** The launcher's own pick of trading fee: one template per level, made by the owner's setup. */
describe("Bodycount AI on Solana, launcher-picked fees", { timeout: 120_000 }, () => {
  test("setup makes the 1% to 5% templates in three transactions, then a 5% coin charges 5% flat", async () => {
    const svm = newBank();
    const owner = await fundedWallet(svm, 5n);
    const creator = await fundedWallet(svm, 10n);
    const trader = await fundedWallet(svm, 100n);
    const client = new DynamicBondingCurveClient(bankRpc(svm));
    const before = svm.getBalance(owner.address)!;
    const partner = {
      name: "Bodycount AI",
      website: "https://www.bodycountai.lol",
      logo: "https://www.bodycountai.lol/apple-icon.png",
    };
    // One transaction at a time, each with a fresh blockhash, as the setup page does it.
    const txs = [];
    let left: (typeof SOLANA_FEE_LEVELS_BPS)[number][] = [...SOLANA_FEE_LEVELS_BPS];
    while (left.length > 0) {
      const [tx] = await buildSetupTransactions(
        bankRpc(svm),
        lifetime(svm),
        owner.address,
        txs.length === 0 ? partner : null,
        left,
      );
      expect(Buffer.from(tx!.transaction, "base64").length).toBeLessThanOrEqual(
        MAX_TRANSACTION_BYTES,
      );
      await walletSignAndSend(svm, owner, tx!.transaction);
      txs.push(tx!);
      left = left.filter((f) => !tx!.templates.some((t) => t.feeBps === f));
    }
    expect(txs).toHaveLength(3);
    const templates = txs.flatMap((t) => t.templates);
    expect(templates.map((t) => t.feeBps)).toEqual([100, 200, 300, 400, 500]);
    console.log(
      `setup of all five templates cost ${Number(before - svm.getBalance(owner.address)!) / 1e9} SOL`,
    );

    // A later setup of only the four missing levels (the partner name already exists).
    const owner2 = await fundedWallet(svm, 5n);
    const before2 = svm.getBalance(owner2.address)!;
    const first = await buildSetupTransactions(
      bankRpc(svm),
      lifetime(svm),
      owner2.address,
      { name: "X", website: "https://example.com", logo: "https://example.com/l.png" },
      [100],
    );
    await walletSignAndSend(svm, owner2, first[0]!.transaction);
    const mid2 = svm.getBalance(owner2.address)!;
    for (const levels of [
      [200, 300],
      [400, 500],
    ] as const) {
      const [tx] = await buildSetupTransactions(
        bankRpc(svm),
        lifetime(svm),
        owner2.address,
        null,
        levels,
      );
      expect(tx!.templates).toHaveLength(2);
      await walletSignAndSend(svm, owner2, tx!.transaction);
    }
    console.log(
      `one template ${Number(before2 - mid2) / 1e9} SOL; four more ${Number(mid2 - svm.getBalance(owner2.address)!) / 1e9} SOL`,
    );

    for (const t of templates) {
      const cfg = (await client.state.getPoolConfig(t.address))!;
      expect(cfg.feeClaimer).toBe(owner.address);
      expect(cfg.creatorTradingFeePercentage).toBe(80);
    }

    const five = templates.find((t) => t.feeBps === 500)!;
    const launch = await buildLaunchTransaction(bankRpc(svm), lifetime(svm), {
      config: five.address,
      creator: creator.address,
      name: "Five Percent",
      symbol: "FIVE",
      uri: "https://www.bodycountai.lol/meta/five.json",
      firstBuyLamports: 0n,
      firstBuyMinimumOut: 0n,
    });
    await walletSignAndSend(svm, creator, launch.transaction);
    const pool = launch.pool;
    const feeOn = async (sol: bigint) => {
      const b = (await client.state.getPool(pool))!.poolState;
      const { instructions } = await client.pool.swap({
        pool,
        owner: trader,
        payer: trader,
        amountIn: sol,
        minimumAmountOut: 0n,
        swapBaseForQuote: false,
        referralTokenAccount: null,
      });
      await sendInstructions(svm, instructions, trader);
      const a = (await client.state.getPool(pool))!.poolState;
      return (
        a.partnerQuoteFee +
        a.creatorQuoteFee +
        a.protocolQuoteFee -
        (b.partnerQuoteFee + b.creatorQuoteFee + b.protocolQuoteFee)
      );
    };
    const early = await feeOn(LAMPORTS_PER_SOL);
    advance(svm, 600n);
    const late = await feeOn(LAMPORTS_PER_SOL);
    console.log(
      `5% coin, fee per 1 SOL buy: first second ${early}, ten minutes later ${late} lamports`,
    );
    for (const f of [early, late]) {
      expect(f).toBeGreaterThanOrEqual(49_500_000n);
      expect(f).toBeLessThanOrEqual(50_500_000n);
    }

    // Listing across every template finds the coin and knows which one it is on.
    const coins = await listSolanaCoins(
      bankRpc(svm),
      templates.map((t) => t.address),
    );
    expect(coins.map((c) => [c.symbol, c.config])).toEqual([["FIVE", five.address]]);
  });
});
