// @vitest-environment node
import { DAMM_V2_PROGRAM_ID, deriveDbcPoolAuthority } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { countSolanaHolders } from "./reads";

type Rpc = Parameters<typeof countSolanaHolders>[0];

/** A made-up wallet address, the same for the same seed. */
function wallet(seed: number): Address {
  return getAddressDecoder().decode(new Uint8Array(32).fill(seed));
}

/** What Solana returns for one token account, cut to owner (32 bytes) and amount (8 bytes). */
function tokenAccount(owner: Address, amount: bigint) {
  const bytes = new Uint8Array(40);
  bytes.set(getAddressEncoder().encode(owner), 0);
  new DataView(bytes.buffer).setBigUint64(32, amount, true);
  return { account: { data: [Buffer.from(bytes).toString("base64"), "base64"] } };
}

/** A stand-in for Solana that answers the one token-account query with these accounts. */
function solanaWith(accounts: ReturnType<typeof tokenAccount>[]) {
  const calls: { program: string; config: unknown }[] = [];
  const rpc = {
    getProgramAccounts: (program: string, config: unknown) => {
      calls.push({ program, config });
      return { send: async () => accounts };
    },
  } as unknown as Rpc;
  return { rpc, calls };
}

describe("Solana body count", () => {
  it("counts real wallets only: the launch curve's and the graduated pool's vaults never count", async () => {
    const curveVault = await deriveDbcPoolAuthority();
    const [poolVault] = await getProgramDerivedAddress({
      programAddress: DAMM_V2_PROGRAM_ID,
      seeds: ["pool_authority"],
    });
    const { rpc } = solanaWith([
      tokenAccount(curveVault, 800_000_000n * 10n ** 6n),
      tokenAccount(poolVault, 150_000_000n * 10n ** 6n),
      tokenAccount(wallet(1), 5_000n),
      tokenAccount(wallet(2), 1n),
      tokenAccount(wallet(3), 42n),
    ]);
    expect(await countSolanaHolders(rpc, wallet(9))).toBe(3);
  });

  it("counts a wallet once however many token accounts it has, and skips empty ones", async () => {
    const { rpc } = solanaWith([
      tokenAccount(wallet(1), 10n),
      tokenAccount(wallet(1), 20n),
      tokenAccount(wallet(2), 0n),
      tokenAccount(wallet(3), 7n),
    ]);
    expect(await countSolanaHolders(rpc, wallet(9))).toBe(2);
  });

  it("asks Solana only for this coin's token accounts", async () => {
    const mint = wallet(9);
    const { rpc, calls } = solanaWith([]);
    expect(await countSolanaHolders(rpc, mint)).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.program).toBe(TOKEN_PROGRAM_ADDRESS);
    expect(
      JSON.stringify(calls[0]!.config, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
    ).toContain(mint);
  });
});
