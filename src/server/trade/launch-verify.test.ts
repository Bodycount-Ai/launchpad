import { describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  encodeEventTopics,
  encodeFunctionData,
  encodeAbiParameters,
} from "viem";

vi.mock("server-only", () => ({}));

import * as pinned from "@/lib/launch/pinned";
import * as rpc from "@/lib/wallet/rpc";
import { createFakeWallet } from "../../../tests/fake-wallet";
import {
  CLAIM_FOR_SELECTOR,
  CREATE_LAUNCH_SELECTOR,
  LAUNCH_ABI,
  MAX_LAUNCH_FEE_WEI,
  NATIVE_LAUNCH_FEE_CALLDATA,
  OWED_SELECTOR,
  checkLaunchCall,
  claimForEthCalldata,
  launchedTokenFromLogs,
  owedEthCalldata,
  withPlatformFee,
} from "./launch-verify";
import { REGISTRY } from "./registry";
import recorded from "./__fixtures__/clanker-prepare-2026-12-17.json";

const ME = "0x1111111111111111111111111111111111111111" as const;
const OTHER = "0x2222222222222222222222222222222222222222" as const;
const ZERO = "0x0000000000000000000000000000000000000000" as const;
const NOW = 1_800_000_000;
const PCT = BigInt(1_000_000);

type Params = Parameters<
  typeof encodeFunctionData<typeof LAUNCH_ABI, "createLaunch">
>[0]["args"][0];

function params(
  patch: Partial<Params> = {},
  tax: Partial<Params["taxConfiguration"]> = {},
): Params {
  return {
    creator: ME,
    feeSlots: [{ recipient: ME, admin: ME, relativeWeightBps: 10_000, isCreator: true }],
    tokenName: "Toaster Frog",
    tokenSymbol: "TOAST",
    tokenContractURI: "",
    creatorSalt: `0x${"ab".repeat(32)}`,
    quoteToken: ZERO,
    expectedConfigVersion: BigInt(1),
    deadline: BigInt(NOW + 3600),
    metadataEditable: true,
    metadataKeys: ["image", "description"],
    metadataValues: ["ipfs://bafy", "a frog"],
    taxConfiguration: {
      buyTaxRate: Number(BigInt(2) * PCT),
      sellTaxRate: Number(BigInt(3) * PCT),
      creatorAllocationShare: 100_000_000,
      burnAllocationShare: 0,
      dividendAllocationShare: 0,
      integratorAllocationShare: 0,
      minimumDividendHolding: BigInt(0),
      ...tax,
    },
    creatorFeeRecipient: ME,
    integratorFeeRecipient: ZERO,
    antiSnipeEnabled: true,
    ...patch,
  };
}

const data = (p: Params = params()) =>
  encodeFunctionData({ abi: LAUNCH_ABI, functionName: "createLaunch", args: [p] });
const PLATFORM = pinned.PLATFORM_FEE_RECIPIENT;
/** The transaction the wallet is asked to send: Clanker's call with Bodycount's platform fee. */
const withFee = (p: Params = params()) => withPlatformFee(data(p))!;
const want = {
  creator: ME,
  name: "Toaster Frog",
  symbol: "TOAST",
  buyTaxPercent: 2,
  sellTaxPercent: 3,
  nowSeconds: NOW,
};
const FEE = BigInt("100000000000000");
const good = () => ({ to: REGISTRY.factory.address, value: FEE, data: data() });

describe("pinned launch constants", () => {
  it("match the server registry and verifier", () => {
    expect(pinned.PINNED_FACTORY_ADDRESS).toBe(REGISTRY.factory.address.toLowerCase());
    expect(pinned.PINNED_FEE_ESCROW_ADDRESS).toBe(REGISTRY.feeEscrow.address.toLowerCase());
    expect(pinned.CREATE_LAUNCH_SELECTOR).toBe(CREATE_LAUNCH_SELECTOR);
    expect(pinned.CLAIM_FOR_SELECTOR).toBe(CLAIM_FOR_SELECTOR);
    expect(pinned.MAX_LAUNCH_VALUE_WEI).toBe(MAX_LAUNCH_FEE_WEI);
  });
  it("selectors are the ABI's", () => {
    expect(data().slice(0, 10)).toBe(CREATE_LAUNCH_SELECTOR);
    expect(claimForEthCalldata(ME).slice(0, 10)).toBe(CLAIM_FOR_SELECTOR);
    expect(owedEthCalldata(ME).slice(0, 10)).toBe(OWED_SELECTOR);
    expect(encodeFunctionData({ abi: LAUNCH_ABI, functionName: "nativeLaunchFee" })).toBe(
      NATIVE_LAUNCH_FEE_CALLDATA,
    );
  });
  it("the wallet's word positions point at the right fields of real calldata", () => {
    const d = data();
    const word = (i: number) => d.slice(10 + i * 64, 10 + i * 64 + 64);
    const aw = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");
    const W = pinned.LAUNCH_WORDS;
    expect(BigInt(`0x${word(W.tupleOffset)}`)).toBe(BigInt(32));
    expect(word(W.creator)).toBe(aw(ME));
    expect(word(W.quoteToken)).toBe(aw(ZERO));
    expect(BigInt(`0x${word(W.buyTaxRate)}`)).toBe(BigInt(2) * PCT);
    expect(BigInt(`0x${word(W.sellTaxRate)}`)).toBe(BigInt(3) * PCT);
    expect(BigInt(`0x${word(W.creatorShare)}`)).toBe(BigInt(100_000_000));
    expect(word(W.creatorFeeRecipient)).toBe(aw(ME));
    const other = data(params({}, { integratorAllocationShare: 7 }));
    expect(
      BigInt(`0x${other.slice(10 + W.integratorShare * 64, 10 + W.integratorShare * 64 + 64)}`),
    ).toBe(BigInt(7));
    const paid = data(params({ integratorFeeRecipient: OTHER }));
    const at = 10 + W.integratorFeeRecipient * 64;
    expect(paid.slice(at, at + 64)).toBe(aw(OTHER));
  });
  it("the platform fee is 20% to the owner's wallet, and the creator keeps 80%", () => {
    expect(pinned.PLATFORM_FEE_SHARE_PERCENT).toBe(20);
    expect(pinned.CREATOR_SHARE_PERCENT).toBe(80);
    expect(pinned.PLATFORM_FEE_RECIPIENT).toBe("0xd3c3c1807ef8485f9e2f1f36f6f3e97a029ef6c0");
  });
});

describe("withPlatformFee", () => {
  const decode = (d: string) =>
    decodeFunctionData({ abi: LAUNCH_ABI, data: pinned.splitAttribution(d)!.body as `0x${string}` })
      .args[0]!;

  it("sets only the integrator share, its recipient and the creator share", () => {
    const before = decode(data());
    const after = decode(withFee());
    // viem decodes addresses checksummed; the pinned recipient is lower case.
    expect({
      ...after,
      integratorFeeRecipient: after.integratorFeeRecipient.toLowerCase(),
    }).toEqual({
      ...before,
      taxConfiguration: {
        ...before.taxConfiguration,
        creatorAllocationShare: 80_000_000,
        integratorAllocationShare: 20_000_000,
      },
      integratorFeeRecipient: PLATFORM,
    });
  });

  it("passes the final check, and only the final check", () => {
    const call = { ...good(), data: withFee() };
    expect(checkLaunchCall(call, { ...want, platformFee: true })).toMatchObject({ ok: true });
    expect(checkLaunchCall(call, want)).toEqual({ ok: false, problem: "integrator" });
    expect(checkLaunchCall(good(), { ...want, platformFee: true })).toEqual({
      ok: false,
      problem: "integrator",
    });
  });

  it.each<[string, Params, string]>([
    [
      "a platform fee to someone else",
      params(
        { integratorFeeRecipient: OTHER },
        { creatorAllocationShare: 80_000_000, integratorAllocationShare: 20_000_000 },
      ),
      "integrator_recipient",
    ],
    [
      "a larger platform share",
      params(
        { integratorFeeRecipient: PLATFORM },
        { creatorAllocationShare: 70_000_000, integratorAllocationShare: 30_000_000 },
      ),
      "integrator",
    ],
    [
      "a creator share that is not the rest",
      params(
        { integratorFeeRecipient: PLATFORM },
        { creatorAllocationShare: 70_000_000, integratorAllocationShare: 20_000_000 },
      ),
      "creator_share",
    ],
  ])("the final check refuses %s", (_l, p, problem) => {
    expect(checkLaunchCall({ ...good(), data: data(p) }, { ...want, platformFee: true })).toEqual({
      ok: false,
      problem,
    });
  });

  it("returns null for calldata it cannot read", () => {
    expect(withPlatformFee("0x1234")).toBeNull();
    expect(withPlatformFee("not hex")).toBeNull();
  });
});

describe("checkLaunchCall", () => {
  it("accepts the launch the person reviewed and reads the image", () => {
    expect(checkLaunchCall(good(), want)).toEqual({
      ok: true,
      deadline: NOW + 3600,
      imageUrl: "ipfs://bafy",
      attribution: null,
    });
  });

  it("accepts a zero creator field (Clanker's API sends it; the factory takes the sender)", () => {
    const r = checkLaunchCall({ ...good(), data: data(params({ creator: ZERO })) }, want);
    expect(r).toMatchObject({ ok: true });
  });

  it.each<[string, () => Parameters<typeof checkLaunchCall>[0], string]>([
    ["another target", () => ({ ...good(), to: OTHER }), "target"],
    ["a fee above the cap", () => ({ ...good(), value: MAX_LAUNCH_FEE_WEI + BigInt(1) }), "value"],
    ["another function", () => ({ ...good(), data: `0x527abb34${data().slice(10)}` }), "function"],
    ["trailing bytes", () => ({ ...good(), data: `${data()}00` }), "encoding"],
    ["another creator", () => ({ ...good(), data: data(params({ creator: OTHER })) }), "creator"],
    [
      "another name",
      () => ({ ...good(), data: data(params({ tokenName: "Toaster Fr0g" })) }),
      "name",
    ],
    [
      "another symbol",
      () => ({ ...good(), data: data(params({ tokenSymbol: "T0AST" })) }),
      "symbol",
    ],
    ["a non-ETH pair", () => ({ ...good(), data: data(params({ quoteToken: OTHER })) }), "quote"],
    [
      "a fee slot paying someone else",
      () => ({
        ...good(),
        data: data(
          params({
            feeSlots: [{ recipient: OTHER, admin: ME, relativeWeightBps: 10_000, isCreator: true }],
          }),
        ),
      }),
      "fee_recipient",
    ],
    [
      "a fee slot someone else can change",
      () => ({
        ...good(),
        data: data(
          params({
            feeSlots: [{ recipient: ME, admin: OTHER, relativeWeightBps: 10_000, isCreator: true }],
          }),
        ),
      }),
      "fee_admin",
    ],
    [
      "a fee slot with no admin",
      () => ({
        ...good(),
        data: data(
          params({
            feeSlots: [{ recipient: ME, admin: ZERO, relativeWeightBps: 10_000, isCreator: true }],
          }),
        ),
      }),
      "fee_admin",
    ],
    [
      "a creator share under 100%",
      () => ({ ...good(), data: data(params({}, { creatorAllocationShare: 50_000_000 })) }),
      "creator_share",
    ],
    [
      "a zero creator share",
      () => ({ ...good(), data: data(params({}, { creatorAllocationShare: 0 })) }),
      "creator_share",
    ],
    [
      "a second slot for someone else",
      () => ({
        ...good(),
        data: data(
          params({
            feeSlots: [
              { recipient: ME, admin: ME, relativeWeightBps: 5_000, isCreator: true },
              { recipient: OTHER, admin: OTHER, relativeWeightBps: 5_000, isCreator: false },
            ],
          }),
        ),
      }),
      "fee_recipient",
    ],
    [
      "creator fees to someone else",
      () => ({ ...good(), data: data(params({ creatorFeeRecipient: OTHER })) }),
      "creator_fee_recipient",
    ],
    [
      "an integrator share",
      () => ({ ...good(), data: data(params({}, { integratorAllocationShare: 1 })) }),
      "integrator",
    ],
    [
      "a burn share",
      () => ({ ...good(), data: data(params({}, { burnAllocationShare: 1 })) }),
      "shares",
    ],
    [
      "a dividend share",
      () => ({ ...good(), data: data(params({}, { dividendAllocationShare: 1 })) }),
      "shares",
    ],
    [
      "another buy tax",
      () => ({ ...good(), data: data(params({}, { buyTaxRate: Number(BigInt(9) * PCT) })) }),
      "buy_tax",
    ],
    [
      "another sell tax",
      () => ({ ...good(), data: data(params({}, { sellTaxRate: Number(PCT) })) }),
      "sell_tax",
    ],
    [
      "an expiring deadline",
      () => ({ ...good(), data: data(params({ deadline: BigInt(NOW + 30) })) }),
      "deadline",
    ],
  ])("refuses %s", (_label, make, problem) => {
    expect(checkLaunchCall(make(), want)).toEqual({ ok: false, problem });
  });
});

describe("launchedTokenFromLogs", () => {
  const TOKEN = "0x3333333333333333333333333333333333333333";
  const topics = encodeEventTopics({
    abi: LAUNCH_ABI,
    eventName: "Launched",
    args: { token: TOKEN, poolId: `0x${"cd".repeat(32)}`, originalCreator: ME },
  });
  const logData = encodeAbiParameters(
    [{ type: "address" }, { type: "uint256" }, { type: "int24" }],
    [ZERO, BigInt(10) ** BigInt(27), 200],
  );
  const log = {
    address: REGISTRY.factory.address.toLowerCase(),
    topics: topics as string[],
    data: logData,
  };

  it("reads the token from the pinned factory's Launched event", () => {
    expect(launchedTokenFromLogs([log], ME)).toBe(TOKEN);
  });
  it("ignores the same event from another contract, or for another creator", () => {
    expect(launchedTokenFromLogs([{ ...log, address: OTHER }], ME)).toBeNull();
    expect(launchedTokenFromLogs([log], OTHER)).toBeNull();
  });
});

describe("wallet senders for a launch and a claim", () => {
  const HASH = `0x${"ef".repeat(32)}`;
  const wallet = () =>
    createFakeWallet({ respond: (m) => (m === "eth_sendTransaction" ? HASH : undefined) });
  const FORK = BigInt(31337);
  const launch = {
    from: ME,
    to: REGISTRY.factory.address,
    value: FEE,
    data: withFee(),
    buyTaxPercent: 2,
    sellTaxPercent: 3,
    chainId: FORK,
  };

  it("sends the checked launch to the pinned factory", async () => {
    const f = wallet();
    await expect(rpc.sendVerifiedLaunch(f.provider, launch)).resolves.toBe(HASH);
    expect(f.calls).toEqual([
      {
        method: "eth_sendTransaction",
        params: [
          {
            from: ME,
            to: pinned.PINNED_FACTORY_ADDRESS,
            value: `0x${FEE.toString(16)}`,
            data: withFee(),
            chainId: "0x7a69",
          },
        ],
      },
    ]);
  });

  it.each<[string, Partial<Record<keyof typeof launch, unknown>>]>([
    ["another target", { to: OTHER }],
    ["Base mainnet without the base tag", { chainId: BigInt(8453) }],
    ["a fee over the cap", { value: MAX_LAUNCH_FEE_WEI + BigInt(1) }],
    ["another creator", { data: withFee(params({ creator: OTHER })) }],
    ["creator fees to someone else", { data: withFee(params({ creatorFeeRecipient: OTHER })) }],
    ["a non-ETH pair", { data: withFee(params({ quoteToken: OTHER })) }],
    ["a tax other than reviewed", { buyTaxPercent: 5 }],
    ["no platform fee (Clanker's call as sent)", { data: data() }],
    [
      "a platform fee to someone else",
      {
        data: data(
          params(
            { integratorFeeRecipient: OTHER },
            { creatorAllocationShare: 80_000_000, integratorAllocationShare: 20_000_000 },
          ),
        ),
      },
    ],
    [
      "a larger platform share",
      {
        data: data(
          params(
            { integratorFeeRecipient: PLATFORM },
            { creatorAllocationShare: 70_000_000, integratorAllocationShare: 30_000_000 },
          ),
        ),
      },
    ],
    [
      "a creator share under 80%",
      {
        data: data(
          params(
            { integratorFeeRecipient: PLATFORM },
            { creatorAllocationShare: 79_000_000, integratorAllocationShare: 20_000_000 },
          ),
        ),
      },
    ],
    ["a burn share", { data: withFee(params({}, { burnAllocationShare: 1 })) }],
    ["another selector", { data: `0x527abb34${withFee().slice(10)}` }],
    ["a truncated calldata", { data: withFee().slice(0, 200) }],
  ])("refuses %s before the wallet is asked", async (_l, patch) => {
    const f = wallet();
    await expect(
      rpc.sendVerifiedLaunch(f.provider, { ...launch, ...patch } as typeof launch),
    ).rejects.toBeInstanceOf(rpc.BuyRefusedError);
    expect(f.calls).toEqual([]);
  });

  it("sends on Base only with the base tag", async () => {
    const f = wallet();
    await expect(
      rpc.sendVerifiedLaunch(f.provider, { ...launch, chainId: BigInt(8453), network: "base" }),
    ).resolves.toBe(HASH);
  });

  it("claims the sender's own ETH fees from the pinned escrow, built here", async () => {
    const f = wallet();
    await expect(rpc.sendFeeClaim(f.provider, { from: ME, chainId: FORK })).resolves.toBe(HASH);
    expect(f.calls).toEqual([
      {
        method: "eth_sendTransaction",
        params: [
          {
            from: ME,
            to: pinned.PINNED_FEE_ESCROW_ADDRESS,
            value: "0x0",
            data: claimForEthCalldata(ME),
            chainId: "0x7a69",
          },
        ],
      },
    ]);
  });
});

describe("a recorded live Clanker launch answer (17 Dec 2026)", () => {
  const rec = recorded as {
    request: { creator: `0x${string}`; name: string; symbol: string };
    deadline: number;
    call: { to: string; value: string; data: string };
  };
  const want = {
    creator: rec.request.creator,
    name: rec.request.name,
    symbol: rec.request.symbol,
    buyTaxPercent: 1,
    sellTaxPercent: 1,
    nowSeconds: rec.deadline - 3_600,
  };
  const call = { to: rec.call.to, value: BigInt(rec.call.value), data: rec.call.data };

  it("passes the server's checks, with Clanker's builder-code suffix read as attribution", () => {
    const r = checkLaunchCall(call, want);
    expect(r).toMatchObject({ ok: true, deadline: rec.deadline, attribution: "bc_l9zlap1l" });
  });

  it("keeps the builder-code suffix and passes the final check with the platform fee", () => {
    const fee = withPlatformFee(call.data)!;
    expect(
      fee.endsWith(call.data.toLowerCase().slice(pinned.splitAttribution(call.data)!.body.length)),
    ).toBe(true);
    expect(checkLaunchCall({ ...call, data: fee }, { ...want, platformFee: true })).toMatchObject({
      ok: true,
      deadline: rec.deadline,
      attribution: "bc_l9zlap1l",
    });
  });

  it("passes the wallet's own checks once the platform fee is added", async () => {
    const f = createFakeWallet({
      respond: (m) => (m === "eth_sendTransaction" ? `0x${"ab".repeat(32)}` : undefined),
    });
    await expect(
      rpc.sendVerifiedLaunch(f.provider, {
        from: want.creator,
        to: call.to.toLowerCase(),
        value: call.value,
        data: withPlatformFee(call.data)!,
        buyTaxPercent: 1,
        sellTaxPercent: 1,
        chainId: BigInt(31337),
      }),
    ).resolves.toMatch(/^0x/);
  });

  it("is refused for anyone else, or with any other bytes after the encoding", () => {
    expect(checkLaunchCall(call, { ...want, creator: OTHER })).toMatchObject({ ok: false });
    expect(checkLaunchCall({ ...call, data: `${call.data}00` }, want)).toMatchObject({
      ok: false,
      problem: "encoding",
    });
    const body = pinned.splitAttribution(call.data)!.body;
    expect(checkLaunchCall({ ...call, data: `${body}deadbeef` }, want)).toMatchObject({
      ok: false,
    });
  });
});

describe("splitAttribution", () => {
  const marker = pinned.ERC8021_MARKER;
  const ascii = (s: string) => Buffer.from(s, "ascii").toString("hex");
  const body = `0x${"11".repeat(64)}`;

  it("returns calldata with no marker unchanged", () => {
    expect(pinned.splitAttribution(body)).toEqual({ body, codes: null });
  });

  it("splits a schema-0 suffix of printable codes", () => {
    const d = `${body}${ascii("bc_abc")}0600${marker}`;
    expect(pinned.splitAttribution(d)).toEqual({ body, codes: "bc_abc" });
  });

  it.each([
    ["another schema", `${body}${ascii("bc_abc")}0601${marker}`],
    ["a wrong length byte", `${body}${ascii("bc_abc")}0900${marker}`],
    ["a zero length", `${body}0000${marker}`],
    ["unprintable codes", `${body}0a0b0200${marker}`],
    ["a suffix over the limit", `${body}${ascii("x".repeat(60))}3c00${marker}`],
    ["odd hex", `${body}1${marker}`],
  ])("refuses %s", (_l, d) => {
    expect(pinned.splitAttribution(d)).toBeNull();
  });
});
