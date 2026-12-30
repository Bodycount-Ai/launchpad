import { describe, expect, it } from "vitest";
import { parseTemplates, solanaEnv } from "./env";

const A = "So11111111111111111111111111111111111111112";
const B = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const C = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const base = {
  BODYCOUNT_SOLANA: "enabled",
  SOLANA_RPC_URL: "https://rpc.example.com/?k=x",
  SOLANA_FEE_WALLET: B,
} as unknown as NodeJS.ProcessEnv;

describe("Solana settings", () => {
  it("reads the fee-level templates and refuses anything malformed or repeated", () => {
    expect(parseTemplates(`100:${A}, 300:${C}`)).toEqual([
      { feeBps: 100, address: A },
      { feeBps: 300, address: C },
    ]);
    expect(parseTemplates("")).toEqual([]);
    for (const bad of [
      `600:${A}`,
      `150:${A}`,
      `100:nope`,
      `100:${A},100:${C}`,
      `100:${A},200:${A}`,
      A,
    ])
      expect(parseTemplates(bad)).toBeNull();
  });

  it("needs the setup until the 1% template is listed, and lists what is still missing", () => {
    expect(solanaEnv({ ...base, SOLANA_DBC_CONFIGS: "" }, true)).toMatchObject({
      state: "needs_setup",
      missingFeeBps: [100, 200, 300, 400, 500],
    });
    expect(solanaEnv({ ...base, SOLANA_DBC_CONFIGS: `300:${C}` }, true)).toMatchObject({
      state: "needs_setup",
      missingFeeBps: [100, 200, 400, 500],
    });
    expect(solanaEnv({ ...base, SOLANA_DBC_CONFIGS: `300:${C},100:${A}` }, true)).toMatchObject({
      state: "ready",
      templates: [
        { feeBps: 100, address: A },
        { feeBps: 300, address: C },
      ],
      missingFeeBps: [200, 400, 500],
    });
  });

  it("no longer reads the first version's single template, which had a sniper fee", () => {
    expect(solanaEnv({ ...base, SOLANA_DBC_CONFIG: A }, true)).toMatchObject({
      state: "needs_setup",
    });
  });

  it("treats a malformed template list as a settings problem", () => {
    expect(solanaEnv({ ...base, SOLANA_DBC_CONFIGS: `100:${A},100:${C}` }, true)).toEqual({
      state: "misconfigured",
      problem: "config",
    });
  });
});
