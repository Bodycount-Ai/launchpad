// A local Solana for previewing the Solana pages: Meteora's real programs in LiteSVM, Bodycount's
// template set up, a few coins launched and traded, served as JSON-RPC on 127.0.0.1:8899.
// Run: npx tsx --conditions react-server tests/solana/preview-bank.ts
import { createServer } from "node:http";
import { DynamicBondingCurveClient, SwapMode } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { buildLaunchTransaction, buildSetupTransaction } from "@/server/solana/tx";
import {
  advance,
  bankRespond,
  bankRpc,
  fundedWallet,
  lifetime,
  newBank,
  sendInstructions,
  walletSignAndSend,
} from "./bank";

async function main() {
  const svm = newBank();
  const owner = await fundedWallet(svm, 5n);
  const setup = await buildSetupTransaction(bankRpc(svm), lifetime(svm), owner.address, {
    name: "Bodycount AI",
    website: "https://www.bodycountai.lol",
    logo: "https://www.bodycountai.lol/apple-icon.png",
  });
  await walletSignAndSend(svm, owner, setup.transaction);
  const client = new DynamicBondingCurveClient(bankRpc(svm));

  const coins: [string, string, bigint, number][] = [
    ["Walk Of Shame", "WALK", 2_000_000_000n, 9],
    ["Left On Read", "READ", 500_000_000n, 4],
    ["Last Call Frog", "FROG", 1_000_000_000n, 2],
  ];
  for (const [name, symbol, firstBuy, buyers] of coins) {
    const creator = await fundedWallet(svm, 20n);
    const l = await buildLaunchTransaction(bankRpc(svm), lifetime(svm), {
      config: setup.config,
      creator: creator.address,
      name,
      symbol,
      uri: `https://example.invalid/${symbol}.json`,
      firstBuyLamports: firstBuy,
      firstBuyMinimumOut: 1n,
    });
    await walletSignAndSend(svm, creator, l.transaction);
    advance(svm, 300n);
    for (let i = 0; i < buyers; i++) {
      const t = await fundedWallet(svm, 200n);
      const { instructions } = await client.pool.swap2({
        pool: l.pool,
        owner: t,
        payer: t,
        swapBaseForQuote: false,
        swapMode: SwapMode.PartialFill,
        amountIn: BigInt(1 + i) * 1_000_000_000n,
        minimumAmountOut: 0n,
        referralTokenAccount: null,
      });
      await sendInstructions(svm, instructions, t);
    }
    console.log(`launched ${symbol} mint=${l.mint}`);
  }
  console.log(`CONFIG=${setup.config}`);
  console.log(`OWNER=${owner.address}`);

  createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        const payload = JSON.parse(body);
        const out = Array.isArray(payload)
          ? payload.map((p) => bankRespond(svm, p))
          : bankRespond(svm, payload);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? Number(v) : v)));
      } catch (e) {
        res.statusCode = 400;
        res.end(String(e));
      }
    });
  }).listen(8899, "127.0.0.1", () => console.log("bank listening on 127.0.0.1:8899"));
}

void main();
