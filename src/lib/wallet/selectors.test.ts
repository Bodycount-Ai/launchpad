import { describe, expect, it } from "vitest";
import { BALANCE_OF_SELECTOR, DECIMALS_CALLDATA } from "./rpc";

/**
 * An independent keccak-256 (the original Keccak padding, as Ethereum uses; NOT NIST SHA3-256),
 * written here so the ERC-20 selectors are checked without trusting the numbers we wrote down.
 */
const MASK = (BigInt(1) << BigInt(64)) - BigInt(1);
const RC = [
  "0x0000000000000001",
  "0x0000000000008082",
  "0x800000000000808a",
  "0x8000000080008000",
  "0x000000000000808b",
  "0x0000000080000001",
  "0x8000000080008081",
  "0x8000000000008009",
  "0x000000000000008a",
  "0x0000000000000088",
  "0x0000000080008009",
  "0x000000008000000a",
  "0x000000008000808b",
  "0x800000000000008b",
  "0x8000000000008089",
  "0x8000000000008003",
  "0x8000000000008002",
  "0x8000000000000080",
  "0x000000000000800a",
  "0x800000008000000a",
  "0x8000000080008081",
  "0x8000000000008080",
  "0x0000000080000001",
  "0x8000000080008008",
].map((h) => BigInt(h));
const ROT = [
  [0, 36, 3, 41, 18],
  [1, 44, 10, 45, 2],
  [62, 6, 43, 15, 61],
  [28, 55, 25, 21, 56],
  [27, 20, 39, 8, 14],
];
const rotl = (x: bigint, n: number) =>
  n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK;

function keccakF(a: bigint[][]) {
  for (let round = 0; round < 24; round++) {
    const c = [0, 1, 2, 3, 4].map((x) => a[x][0] ^ a[x][1] ^ a[x][2] ^ a[x][3] ^ a[x][4]);
    const d = [0, 1, 2, 3, 4].map((x) => c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1));
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x][y] ^= d[x];
    const b: bigint[][] = [0, 1, 2, 3, 4].map(() => [0, 1, 2, 3, 4].map(() => BigInt(0)));
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++) b[y][(2 * x + 3 * y) % 5] = rotl(a[x][y], ROT[x][y]);
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++)
        a[x][y] = b[x][y] ^ (~b[(x + 1) % 5][y] & MASK & b[(x + 2) % 5][y]);
    a[0][0] ^= RC[round];
  }
}

export function keccak256Hex(text: string): string {
  const rate = 136;
  const input = new TextEncoder().encode(text);
  const padded = new Uint8Array(Math.ceil((input.length + 1) / rate) * rate);
  padded.set(input);
  padded[input.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const a: bigint[][] = [0, 1, 2, 3, 4].map(() => [0, 1, 2, 3, 4].map(() => BigInt(0)));
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = BigInt(0);
      for (let j = 7; j >= 0; j--) lane = (lane << BigInt(8)) | BigInt(padded[off + i * 8 + j]);
      a[i % 5][Math.floor(i / 5)] ^= lane;
    }
    keccakF(a);
  }
  let out = "";
  for (let i = 0; i < 4; i++) {
    const lane = a[i % 5][Math.floor(i / 5)];
    for (let j = 0; j < 8; j++)
      out += Number((lane >> BigInt(8 * j)) & BigInt(255))
        .toString(16)
        .padStart(2, "0");
  }
  return out;
}

describe("independent keccak-256 (known vectors)", () => {
  it("matches the published test vectors", () => {
    expect(keccak256Hex("")).toBe(
      "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    );
    expect(keccak256Hex("abc")).toBe(
      "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45",
    );
    // The best-known selector in Ethereum: transfer(address,uint256) -> a9059cbb.
    expect(keccak256Hex("transfer(address,uint256)").slice(0, 8)).toBe("a9059cbb");
    // A message longer than one 136-byte block exercises multi-block absorption.
    expect(keccak256Hex("a".repeat(200))).toHaveLength(64);
  });
});

describe("ERC-20 selectors used for balance reads", () => {
  it("balanceOf(address) is the first 4 bytes of its signature hash", () => {
    expect(BALANCE_OF_SELECTOR).toBe("0x" + keccak256Hex("balanceOf(address)").slice(0, 8));
  });
  it("decimals() is the first 4 bytes of its signature hash, with no arguments", () => {
    expect(DECIMALS_CALLDATA).toBe("0x" + keccak256Hex("decimals()").slice(0, 8));
  });
  it("the selectors are what we expect and not state-changing ones", () => {
    expect(BALANCE_OF_SELECTOR).toBe("0x70a08231");
    expect(DECIMALS_CALLDATA).toBe("0x313ce567");
    for (const bad of [
      "transfer(address,uint256)",
      "approve(address,uint256)",
      "transferFrom(address,address,uint256)",
    ]) {
      expect("0x" + keccak256Hex(bad).slice(0, 8)).not.toBe(BALANCE_OF_SELECTOR);
    }
  });
});
