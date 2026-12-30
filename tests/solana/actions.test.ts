// @vitest-environment node
import { type Address, type KeyPairSigner } from "@solana/kit";
import type { LiteSVM } from "litesvm";
import { beforeAll, describe, expect, test } from "vitest";
import type { SolanaFeeBps } from "@/server/solana/curve";
import {
  prepareSolanaClaim,
  prepareSolanaLaunch,
  prepareSolanaSetup,
  solanaClaimable,
} from "@/server/solana/actions";
import type { SolanaEnv } from "@/server/solana/env";
import { listSolanaCoins } from "@/server/solana/reads";
import { kvCoinStore, pathFromLink, type CoinStore, type KvFiles } from "@/server/solana/storage";
import { solanaCoinLinks, solanaCoinPicture } from "@/server/solana/media";
import {
  advance,
  bankRpc,
  fundedWallet,
  lifetime,
  newBank,
  sendInstructions,
  walletSignAndSend,
} from "./bank";
import { DynamicBondingCurveClient } from "@meteora-ag/dynamic-bonding-curve-sdk";
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address as KitAddress,
} from "@solana/kit";
import { checkSolanaTransaction } from "@/lib/solana-wallet/standard";

// A real 1x1 PNG.
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const ORIGIN = "https://www.bodycountai.lol";

/** A Workers KV namespace in memory, shaped like the real one. */
function memoryKv(): KvFiles & { entries: Map<string, { value: ArrayBuffer; metadata: unknown }> } {
  const entries = new Map<string, { value: ArrayBuffer; metadata: unknown }>();
  return {
    entries,
    async getWithMetadata(key) {
      const e = entries.get(key);
      return e
        ? { value: e.value.slice(0), metadata: e.metadata }
        : { value: null, metadata: null };
    },
    async put(key, value, options) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      entries.set(key, { value: bytes.slice().buffer, metadata: options?.metadata ?? null });
    },
  };
}

function memoryStore(): CoinStore & {
  files: { size: number; get(path: string): { bytes: Uint8Array; type: string } | undefined };
} {
  const kv = memoryKv();
  const store = kvCoinStore(kv, ORIGIN);
  return {
    ...store,
    files: {
      get size() {
        return kv.entries.size;
      },
      get(path) {
        const e = kv.entries.get(path);
        return e
          ? { bytes: new Uint8Array(e.value), type: (e.metadata as { type: string }).type }
          : undefined;
      },
    },
  };
}

const draft = {
  name: "Walk Of Shame",
  symbol: "WALK",
  description: "Pumps by sunrise, regrets by noon.",
  imageDataUrl: PNG,
  website: "",
  x: "https://x.com/bodycountai",
  telegram: "",
  github: "https://github.com/Bodycount-Ai",
};

describe("Solana API actions on the local bank", { timeout: 120_000 }, () => {
  let svm: LiteSVM;
  let owner: KeyPairSigner;
  let creator: KeyPairSigner;
  let config: Address;
  let env: SolanaEnv;
  let mint: Address;
  let pool: Address;
  const store = memoryStore();
  const life = async () => lifetime(svm);

  beforeAll(async () => {
    svm = newBank();
    owner = await fundedWallet(svm, 5n);
    creator = await fundedWallet(svm, 50n);
  });

  test("setup is offered only to the owner's wallet, only before it is done", async () => {
    const needs: SolanaEnv = {
      state: "needs_setup",
      rpc: bankRpc(svm),
      feeWallet: owner.address,
      missingFeeBps: [100, 200, 300, 400, 500],
    };
    expect(await prepareSolanaSetup({ state: "off" }, life, owner.address)).toMatchObject({
      ok: false,
      refusal: "solana_off",
    });
    expect(await prepareSolanaSetup(needs, life, creator.address)).toMatchObject({
      ok: false,
      refusal: "not_owner",
    });
    expect(await prepareSolanaSetup(needs, life, "not an address")).toMatchObject({
      ok: false,
      refusal: "invalid_request",
    });
    // One transaction per call; the page names what it has made so far.
    const made: { feeBps: SolanaFeeBps; address: Address }[] = [];
    for (;;) {
      const r = await prepareSolanaSetup(
        needs,
        life,
        owner.address,
        made.map((m) => m.feeBps),
      );
      if (!r.ok) throw new Error(r.refusal);
      expect(checkSolanaTransaction(r.value.transaction.transaction, owner.address).ok).toBe(true);
      await walletSignAndSend(svm, owner, r.value.transaction.transaction);
      made.push(...r.value.transaction.templates);
      if (r.value.remaining === 0) break;
    }
    expect(made.map((m) => m.feeBps)).toEqual([100, 200, 300, 400, 500]);
    expect(
      await prepareSolanaSetup(needs, life, owner.address, [100, 200, 300, 400, 500]),
    ).toMatchObject({ ok: false, refusal: "already_set_up" });
    expect(await prepareSolanaSetup(needs, life, owner.address, ["x"])).toMatchObject({
      ok: false,
      refusal: "invalid_request",
    });
    config = made[0]!.address;
    env = {
      state: "ready",
      rpc: bankRpc(svm),
      feeWallet: owner.address,
      templates: made,
      missingFeeBps: [],
      canStore: true,
    };
    expect(await prepareSolanaSetup(env, life, owner.address)).toMatchObject({
      ok: false,
      refusal: "already_set_up",
    });
  });

  test("a launch goes on the template of the fee the launcher picked, and only an open one", async () => {
    const pick = await prepareSolanaLaunch(env, store, life, {
      creator: creator.address,
      draft: { ...draft, name: "Three Percent", symbol: "THREE" },
      firstBuySol: 0,
      feeBps: 300,
    });
    if (!pick.ok) throw new Error(`${pick.refusal} ${pick.detail}`);
    const three = env.state === "ready" ? env.templates.find((t) => t.feeBps === 300)!.address : "";
    const client = new DynamicBondingCurveClient(bankRpc(svm));
    await walletSignAndSend(svm, creator, pick.value.transaction);
    expect((await client.state.getPool(pick.value.pool))!.poolState.config).toBe(three);
    for (const feeBps of [600, 0, 150, "3", null]) {
      expect(
        await prepareSolanaLaunch(env, store, life, {
          creator: creator.address,
          draft,
          firstBuySol: 0,
          feeBps,
        }),
      ).toMatchObject({ ok: false, refusal: "invalid_request", detail: "fee" });
    }
    const onlyOne: SolanaEnv =
      env.state === "ready" ? { ...env, templates: env.templates.slice(0, 1) } : env;
    expect(
      await prepareSolanaLaunch(onlyOne, store, life, {
        creator: creator.address,
        draft,
        firstBuySol: 0,
        feeBps: 500,
      }),
    ).toMatchObject({ ok: false, refusal: "invalid_request", detail: "fee" });
  });

  test("a launch stores the picture and metadata, then the creator's wallet signs it", async () => {
    const r = await prepareSolanaLaunch(env, store, life, {
      creator: creator.address,
      draft,
      firstBuySol: 0.5,
    });
    if (!r.ok) throw new Error(`${r.refusal} ${r.detail}`);
    mint = r.value.mint;
    pool = r.value.pool;
    expect(r.value.metadataUrl).toBe(`${ORIGIN}/api/sol/file/${mint}/metadata.json`);
    const meta = JSON.parse(
      new TextDecoder().decode(store.files.get(`solana/${mint}/metadata.json`)!.bytes),
    );
    expect(meta).toMatchObject({
      name: "Walk Of Shame",
      symbol: "WALK",
      image: `${ORIGIN}/api/sol/file/${mint}/logo.png`,
      external_url: `https://www.bodycountai.lol/token/${mint}`,
      extensions: {
        twitter: "https://x.com/bodycountai",
        github: "https://github.com/Bodycount-Ai",
      },
    });
    expect(meta.extensions).not.toHaveProperty("website");
    // The coin page reads the creator's links back from the same file.
    expect(await solanaCoinLinks({ mint, uri: r.value.metadataUrl }, store)).toEqual({
      website: null,
      x: "https://x.com/bodycountai",
      telegram: null,
      github: "https://github.com/Bodycount-Ai",
    });
    expect(await solanaCoinLinks({ mint, uri: "https://evil.example/x.json" }, store)).toBeNull();
    expect(store.files.get(`solana/${mint}/logo.png`)!.type).toBe("image/png");
    // The coin page shows the stored logo, read back through the metadata file's own links.
    const pic = await solanaCoinPicture({ mint, uri: r.value.metadataUrl }, store);
    expect(pic?.type).toBe("image/png");
    expect(pic?.bytes.byteLength).toBe(
      store.files.get(`solana/${mint}/logo.png`)!.bytes.byteLength,
    );
    // Another coin's link, or a link off this store, shows nothing.
    expect(
      await solanaCoinPicture({ mint: creator.address, uri: r.value.metadataUrl }, store),
    ).toBeNull();
    expect(await solanaCoinPicture({ mint, uri: "https://evil.example/x.json" }, store)).toBeNull();
    // The browser's own check passes for the creator's wallet and fails for any other payer.
    expect(checkSolanaTransaction(r.value.transaction, creator.address).ok).toBe(true);
    expect(checkSolanaTransaction(r.value.transaction, owner.address)).toEqual({
      ok: false,
      problem: "payer",
    });
    await walletSignAndSend(svm, creator, r.value.transaction);
    const coins = await listSolanaCoins(bankRpc(svm), config);
    expect(coins.map((c) => [c.symbol, c.uri])).toEqual([["WALK", r.value.metadataUrl]]);
  });

  test("bad launches are refused before anything is stored", async () => {
    const before = store.files.size;
    const cases: [object, unknown, string][] = [
      [{ ...draft, name: "A name that is far too long for Solana" }, 0, "name"],
      [{ ...draft, imageDataUrl: null }, 0, "image"],
      [{ ...draft, symbol: "SOL" }, 0, "reserved"],
      [{ ...draft, github: "https://gitlab.com/someone" }, 0, "github"],
      [{ ...draft, github: "http://github.com/someone" }, 0, "github"],
      [draft, 11, "first_buy"],
      [draft, -1, "first_buy"],
    ];
    for (const [d, sol, detail] of cases) {
      const r = await prepareSolanaLaunch(env, store, life, {
        creator: creator.address,
        draft: d,
        firstBuySol: sol,
      });
      expect(r).toMatchObject({ ok: false, refusal: "invalid_request", detail });
    }
    expect(
      await prepareSolanaLaunch({ ...env, canStore: false } as SolanaEnv, store, life, {
        creator: creator.address,
        draft,
        firstBuySol: 0,
      }),
    ).toMatchObject({ ok: false, refusal: "storage_off" });
    expect(store.files.size).toBe(before);
  });

  test("claims: each wallet sees and claims only its own side", async () => {
    const trader = await fundedWallet(svm, 50n);
    advance(svm, 600n);
    const client = new DynamicBondingCurveClient(bankRpc(svm));
    const { instructions } = await client.pool.swap({
      pool,
      owner: trader,
      payer: trader,
      amountIn: 5_000_000_000n,
      minimumAmountOut: 0n,
      swapBaseForQuote: false,
      referralTokenAccount: null,
    });
    await sendInstructions(svm, instructions, trader);

    const mine = await solanaClaimable(env, creator.address);
    expect(mine.ok && mine.value.map((r) => [r.symbol, r.role])).toEqual([["WALK", "creator"]]);
    const owners = await solanaClaimable(env, owner.address);
    expect(owners.ok && owners.value.map((r) => [r.symbol, r.role])).toEqual([
      ["WALK", "platform"],
    ]);
    expect(await solanaClaimable(env, trader.address)).toEqual({ ok: true, value: [] });

    expect(
      await prepareSolanaClaim(env, life, { wallet: trader.address, pool, role: "creator" }),
    ).toMatchObject({
      ok: false,
      refusal: "not_owner",
    });
    expect(
      await prepareSolanaClaim(env, life, { wallet: creator.address, pool, role: "platform" }),
    ).toMatchObject({
      ok: false,
      refusal: "not_owner",
    });
    const c = await prepareSolanaClaim(env, life, {
      wallet: creator.address,
      pool,
      role: "creator",
    });
    if (!c.ok) throw new Error(c.refusal);
    await walletSignAndSend(svm, creator, c.value.transaction);
    expect(
      await prepareSolanaClaim(env, life, { wallet: creator.address, pool, role: "creator" }),
    ).toMatchObject({
      ok: false,
      refusal: "nothing_to_claim",
    });
    const o = await prepareSolanaClaim(env, life, {
      wallet: owner.address,
      pool,
      role: "platform",
    });
    if (!o.ok) throw new Error(o.refusal);
    await walletSignAndSend(svm, owner, o.value.transaction);
    expect(await solanaClaimable(env, owner.address)).toEqual({ ok: true, value: [] });
  });

  test("the browser refuses a transaction that calls a program Bodycount never uses", () => {
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(createNoopSigner(creator.address), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime(svm), m),
      (m) =>
        appendTransactionMessageInstructions(
          [
            {
              programAddress: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr" as KitAddress,
              data: new Uint8Array([1]),
            },
          ],
          m,
        ),
    );
    const b64 = getBase64EncodedWireTransaction(compileTransaction(msg));
    expect(checkSolanaTransaction(b64, creator.address)).toEqual({ ok: false, problem: "program" });
    expect(checkSolanaTransaction("not base64!", creator.address).ok).toBe(false);
  });

  test("the store keeps only logos and metadata files, never overwrites, and checks links", async () => {
    const kv = memoryKv();
    const s2 = kvCoinStore(kv, ORIGIN);
    const m = creator.address;
    const link = await s2.put(`solana/${m}/logo.png`, new Uint8Array([1, 2]), "image/png");
    expect(link).toBe(`${ORIGIN}/api/sol/file/${m}/logo.png`);
    await expect(
      s2.put(`solana/${m}/logo.png`, new Uint8Array([3]), "image/png"),
    ).rejects.toThrow();
    await expect(s2.put(`solana/${m}/x.html`, new Uint8Array([3]), "text/html")).rejects.toThrow();
    await expect(
      s2.put(`solana/${m}/logo.png`, new Uint8Array([3]), "image/gif"),
    ).rejects.toThrow();
    await expect(s2.put(`other/${m}/logo.png`, new Uint8Array([3]), "image/png")).rejects.toThrow();
    expect(await s2.get(`solana/${m}/logo.png`)).toEqual({
      bytes: new Uint8Array([1, 2]),
      type: "image/png",
    });
    expect(await s2.get(`solana/${m}/metadata.json`)).toBeNull();
    expect(pathFromLink(link, ORIGIN)).toBe(`solana/${m}/logo.png`);
    expect(pathFromLink(link + "?x=1", ORIGIN)).toBeNull();
    expect(pathFromLink(link.replace(ORIGIN, "https://evil.example"), ORIGIN)).toBeNull();
    expect(pathFromLink(`${ORIGIN}/api/sol/file/${m}/../secret`, ORIGIN)).toBeNull();
  });
});
