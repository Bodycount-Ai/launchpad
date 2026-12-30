import { beforeEach, describe, expect, it } from "vitest";
import * as rpc from "./rpc";
import { createFakeWallet } from "../../../tests/fake-wallet";
import {
  BASE_CHAIN_ID_HEX,
  WALLET_METHODS,
  getAccounts,
  getChainId,
  isBaseChain,
  isProvider,
  parseAccounts,
  parseChainId,
  requestAccounts,
  switchToBase,
  walletErrorKind,
  WalletDataError,
  getEthBalance,
  parseQuantity,
  parseWord,
  readTokenBalance,
  readTokenDecimals,
  BALANCE_OF_SELECTOR,
  type Eip1193Provider,
} from "./rpc";

const A = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";

describe("the module's public surface (no generic wallet access)", () => {
  /** Every runtime export. Adding one is a deliberate act: it must be added here AND to tests/guards.ts. */
  const APPROVED = [
    "BALANCE_OF_SELECTOR",
    "BuyRefusedError",
    "BASE_CHAIN_ID_HEX",
    "DECIMALS_CALLDATA",
    "MAX_DECIMALS",
    "WALLET_METHODS",
    "WalletDataError",
    "getAccounts",
    "getChainId",
    "getEthBalance",
    "isBaseChain",
    "isProvider",
    "parseAccounts",
    "parseChainId",
    "parseQuantity",
    "parseWord",
    "readTokenBalance",
    "readTokenDecimals",
    "requestAccounts",
    "sendVerifiedBuy",
    "sendVerifiedSell",
    "sendTokenApproval",
    "sendPermit2Approval",
    "sendTokenRevoke",
    "sendPermit2Revoke",
    "sendVerifiedLaunch",
    "sendFeeClaim",
    "switchToBase",
    "walletErrorKind",
  ];
  it("exports exactly the approved names", () => {
    expect(Object.keys(rpc).sort()).toEqual([...APPROVED].sort());
  });
  it.each(["walletRequest", "callToken", "send", "request", "rpcCall", "ethCall"])(
    "does not export a generic %s",
    (name) => {
      expect(name in rpc).toBe(false);
    },
  );
  it("no exported function accepts a method name or free-form request: the ones that reach a provider take at most (provider, address[, address])", () => {
    const reach = [
      rpc.requestAccounts,
      rpc.getAccounts,
      rpc.getChainId,
      rpc.switchToBase,
      rpc.getEthBalance,
      rpc.readTokenBalance,
      rpc.readTokenDecimals,
      rpc.sendVerifiedBuy,
    ];
    expect(reach.map((f) => f.length)).toEqual([1, 1, 1, 1, 2, 3, 2, 2]);
  });
  it("only the two fixed token calls can ever reach eth_call, whatever the caller passes", async () => {
    const w = createFakeWallet({
      respond: (m) => (m === "eth_call" ? "0x" + "00".repeat(32) : undefined),
    });
    const token = "0x" + "22".repeat(20);
    const owner = "0x" + "33".repeat(20);
    await rpc.readTokenBalance(w.provider, token, owner);
    await rpc.readTokenDecimals(w.provider, token);
    // Calldata cannot be smuggled through the address arguments.
    const hostile = `${owner.slice(0, 20)}${"a9059cbb".repeat(3)}`;
    await expect(rpc.readTokenBalance(w.provider, token, hostile)).rejects.toThrow();
    await expect(rpc.readTokenBalance(w.provider, `${token}00`, owner)).rejects.toThrow();
    await expect(rpc.readTokenDecimals(w.provider, "0xa9059cbb")).rejects.toThrow();
    const data = w.calls
      .filter((c) => c.method === "eth_call")
      .map((c) => (c.params as [{ data: string; value?: unknown }, string])[0]);
    expect(data).toEqual([
      { to: token, data: `${rpc.BALANCE_OF_SELECTOR}${"0".repeat(24)}${"33".repeat(20)}` },
      { to: token, data: rpc.DECIMALS_CALLDATA },
    ]);
    expect(w.calls.filter((c) => c.method !== "eth_call")).toEqual([]);
  });
});

describe("the method allowlist", () => {
  it("is exactly the connect-and-read methods, plus the one buy send (Phase 4.5b PR A)", () => {
    expect([...WALLET_METHODS]).toEqual([
      "eth_requestAccounts",
      "eth_accounts",
      "eth_chainId",
      "wallet_switchEthereumChain",
      "eth_getBalance",
      "eth_call",
      "eth_sendTransaction",
    ]);
  });
  it.each([
    "eth_signTransaction",
    "eth_sign",
    "personal_sign",
    "eth_signTypedData_v4",
    "wallet_addEthereumChain",
    "wallet_watchAsset",
    "wallet_sendCalls",
    "wallet_requestPermissions",
    "eth_sendRawTransaction",
    "eth_getTransactionCount",
    "eth_getCode",
    "eth_getStorageAt",
    "eth_estimateGas",
    "eth_gasPrice",
    "eth_signTypedData",
    "",
    "ETH_CHAINID",
  ])("%j is not on the allowlist", (method) => {
    expect(WALLET_METHODS as readonly string[]).not.toContain(method);
  });
  it("each exported call sends exactly its method, and the switch carries only Base's chain id", async () => {
    const w = createFakeWallet();
    await requestAccounts(w.provider);
    await getAccounts(w.provider);
    await getChainId(w.provider);
    await switchToBase(w.provider);
    expect(w.calls).toEqual([
      { method: "eth_requestAccounts", params: undefined },
      { method: "eth_accounts", params: undefined },
      { method: "eth_chainId", params: undefined },
      { method: "wallet_switchEthereumChain", params: [{ chainId: "0x2105" }] },
    ]);
    expect(BASE_CHAIN_ID_HEX).toBe("0x2105");
  });
});

describe("parseChainId", () => {
  it("accepts canonical hex quantities", () => {
    expect(parseChainId("0x2105")).toBe(BigInt("8453"));
    expect(parseChainId("0x1")).toBe(BigInt("1"));
    expect(parseChainId("0x0")).toBe(BigInt("0"));
    expect(parseChainId("0xFFFFFFFFFFFFFFFF")).toBe(BigInt("18446744073709551615"));
  });
  it.each([
    8453,
    "8453",
    "0x",
    "0x02105",
    "0X2105",
    " 0x2105",
    "0x2105 ",
    "0xg",
    "0x1" + "0".repeat(16),
    null,
    undefined,
    {},
    [],
    "-0x1",
  ])("rejects %j", (v) => {
    expect(parseChainId(v)).toBeNull();
  });
  it("recognises Base only by its exact id", () => {
    expect(isBaseChain(BigInt("8453"))).toBe(true);
    expect(isBaseChain(BigInt("1"))).toBe(false);
    expect(isBaseChain(null)).toBe(false);
  });
});

describe("parseAccounts", () => {
  it("lower-cases valid addresses and keeps the order (the first is the active one)", () => {
    expect(parseAccounts([A, "0x" + "22".repeat(20)])).toEqual([
      A.toLowerCase(),
      "0x" + "22".repeat(20),
    ]);
    expect(parseAccounts([])).toEqual([]);
  });
  it.each([
    "0x" + "11".repeat(20),
    null,
    undefined,
    {},
    [null],
    ["0x123"],
    [A, "nope"],
    [A + "00"],
    [{ address: A }],
    Array.from({ length: 101 }, () => A),
  ])("rejects %j as a whole", (v) => {
    expect(parseAccounts(v)).toBeNull();
  });
});

describe("walletErrorKind", () => {
  it("maps by numeric code only, never by message", () => {
    expect(walletErrorKind({ code: 4001, message: "x" })).toBe("rejected");
    expect(walletErrorKind({ code: -32002 })).toBe("pending");
    expect(walletErrorKind({ code: 4100 })).toBe("unauthorized");
    expect(walletErrorKind({ code: 4200 })).toBe("unsupported");
    expect(walletErrorKind({ code: -32601 })).toBe("unsupported");
    expect(walletErrorKind({ code: 4900 })).toBe("disconnected");
    expect(walletErrorKind({ code: 4901 })).toBe("disconnected");
    expect(walletErrorKind({ message: "User rejected the request" })).toBe("other");
    expect(walletErrorKind({ code: "4001" })).toBe("other");
    expect(walletErrorKind(null)).toBe("other");
    expect(walletErrorKind("4001")).toBe("other");
  });
});

describe("reading answers", () => {
  it("malformed account answers throw WalletDataError instead of being used", async () => {
    for (const accounts of ["0xabc", [123], null, [A, "x"]]) {
      const w = createFakeWallet({ accounts });
      await expect(requestAccounts(w.provider)).rejects.toBeInstanceOf(WalletDataError);
      await expect(getAccounts(w.provider)).rejects.toBeInstanceOf(WalletDataError);
    }
  });
  it("a non-canonical chain id is null (unknown network), not a guess", async () => {
    for (const chainId of [8453, "8453", "0x02105", undefined]) {
      expect(await getChainId(createFakeWallet({ chainId }).provider)).toBeNull();
    }
  });
  it("wallet errors propagate unchanged (the controller classifies them by code)", async () => {
    const w = createFakeWallet({ reject: { eth_requestAccounts: { code: 4001 } } });
    await expect(requestAccounts(w.provider)).rejects.toMatchObject({ code: 4001 });
  });
});

describe("isProvider", () => {
  it("needs request, on and removeListener (EIP-1193 requires the events)", () => {
    const ok = createFakeWallet().provider;
    expect(isProvider(ok)).toBe(true);
    expect(isProvider({ request: ok.request })).toBe(false);
    expect(isProvider({ ...ok, on: undefined })).toBe(false);
    expect(isProvider({ ...ok, removeListener: "x" })).toBe(false);
    expect(isProvider(null)).toBe(false);
    expect(isProvider("provider")).toBe(false);
  });
  it("types: a fake provider satisfies the interface", () => {
    const p: Eip1193Provider = createFakeWallet().provider;
    expect(typeof p.request).toBe("function");
  });
});

const OWNER = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const TOKEN = "0x" + "aa".repeat(20);
const word = (n: bigint) => "0x" + n.toString(16).padStart(64, "0");

describe("parseQuantity (eth_getBalance answers)", () => {
  it("accepts canonical hex quantities up to 256 bits", () => {
    expect(parseQuantity("0x0")).toBe(BigInt(0));
    expect(parseQuantity("0xde0b6b3a7640000")).toBe(BigInt("1000000000000000000"));
    expect(parseQuantity("0x" + "f".repeat(64))).toBe((BigInt(1) << BigInt(256)) - BigInt(1));
  });
  it.each([
    "0x",
    "0x00",
    "0x0a",
    "0X1",
    "1",
    "1000",
    "0x" + "f".repeat(65),
    "-0x1",
    "0x1.5",
    " 0x1",
    "0xg",
    5,
    null,
    undefined,
    {},
    [],
  ])("rejects %j", (v) => {
    expect(parseQuantity(v)).toBeNull();
  });
  it("a bigint is not a hex string", () => {
    expect(parseQuantity(BigInt(1))).toBeNull();
  });
});

describe("parseWord (eth_call answers)", () => {
  it("accepts exactly 32 bytes of hex", () => {
    expect(parseWord(word(BigInt(0)))).toBe(BigInt(0));
    expect(parseWord(word(BigInt(5)))).toBe(BigInt(5));
    expect(parseWord("0x" + "ff".repeat(32))).toBe((BigInt(1) << BigInt(256)) - BigInt(1));
  });
  it.each([
    "0x",
    "0x0",
    "0x01",
    "0x" + "0".repeat(63),
    "0x" + "0".repeat(65),
    "0x" + "zz".repeat(32),
    "00".repeat(32),
    1,
    null,
    undefined,
    {},
  ])("rejects %j (and an empty answer is never zero)", (v) => {
    expect(parseWord(v)).toBeNull();
  });
});

describe("balance reads", () => {
  it("getEthBalance asks eth_getBalance for the lower-cased owner at latest, and parses wei", async () => {
    const w = createFakeWallet({ respond: () => "0xde0b6b3a7640000" });
    expect(await getEthBalance(w.provider, OWNER)).toBe(BigInt("1000000000000000000"));
    expect(w.calls).toEqual([
      { method: "eth_getBalance", params: [OWNER.toLowerCase(), "latest"] },
    ]);
  });
  it("readTokenBalance sends only balanceOf calldata: the selector and the padded owner", async () => {
    const w = createFakeWallet({ respond: () => word(BigInt(42)) });
    expect(await readTokenBalance(w.provider, TOKEN.toUpperCase().replace("0X", "0x"), OWNER)).toBe(
      BigInt(42),
    );
    expect(w.calls).toEqual([
      {
        method: "eth_call",
        params: [
          {
            to: TOKEN,
            data: `${BALANCE_OF_SELECTOR}${"0".repeat(24)}${OWNER.slice(2).toLowerCase()}`,
          },
          "latest",
        ],
      },
    ]);
    const data = (w.calls[0].params as [{ data: string }, string])[0].data;
    expect(data).toMatch(/^0x70a08231[0-9a-f]{64}$/);
  });
  it("readTokenDecimals sends only decimals() and accepts 0 to 36", async () => {
    for (const d of [0, 6, 18, 36]) {
      const w = createFakeWallet({ respond: () => word(BigInt(d)) });
      expect(await readTokenDecimals(w.provider, TOKEN)).toBe(d);
      expect(w.calls).toEqual([
        { method: "eth_call", params: [{ to: TOKEN, data: "0x313ce567" }, "latest"] },
      ]);
    }
  });
  it.each([37, 255, 256, 2 ** 40])("decimals %j is refused", async (d) => {
    const w = createFakeWallet({ respond: () => word(BigInt(d)) });
    await expect(readTokenDecimals(w.provider, TOKEN)).rejects.toBeInstanceOf(WalletDataError);
  });
  it.each(["0x", "0x0", null, undefined, 5, "0x" + "0".repeat(63), "garbage", {}])(
    "a malformed or empty token answer %j is an error, never zero",
    async (answer) => {
      // undefined from `respond` means "use the default", so wrap it
      const w = createFakeWallet({ respond: () => (answer === undefined ? "0x" : answer) });
      await expect(readTokenBalance(w.provider, TOKEN, OWNER)).rejects.toBeInstanceOf(
        WalletDataError,
      );
      await expect(readTokenDecimals(w.provider, TOKEN)).rejects.toBeInstanceOf(WalletDataError);
    },
  );
  it.each(["0x", "0x00", null, 5, "garbage"])(
    "a malformed eth_getBalance answer %j is an error",
    async (answer) => {
      const w = createFakeWallet({ respond: () => answer });
      await expect(getEthBalance(w.provider, OWNER)).rejects.toBeInstanceOf(WalletDataError);
    },
  );
  it("refuses bad addresses before any request", async () => {
    const w = createFakeWallet({ respond: () => word(BigInt(1)) });
    for (const bad of ["0x123", "nope", "", TOKEN + "00"]) {
      await expect(readTokenBalance(w.provider, bad, OWNER)).rejects.toBeInstanceOf(
        WalletDataError,
      );
      await expect(readTokenBalance(w.provider, TOKEN, bad)).rejects.toBeInstanceOf(
        WalletDataError,
      );
      await expect(getEthBalance(w.provider, bad)).rejects.toBeInstanceOf(WalletDataError);
    }
    expect(w.calls).toEqual([]);
  });
  it("wallet errors propagate for the caller to classify", async () => {
    const w = createFakeWallet({ reject: { eth_call: { code: -32000 } } });
    await expect(readTokenBalance(w.provider, TOKEN, OWNER)).rejects.toMatchObject({
      code: -32000,
    });
  });
});

describe("sendVerifiedBuy (Phase 4.5b PR A: the one send, local fork only)", () => {
  const ROUTER = "0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40";
  const DATA = `0x3593564c${"00".repeat(35 * 32)}`;
  const FORK = BigInt(31337);
  const HASH = `0x${"ab".repeat(32)}`;
  const good = {
    from: A as `0x${string}`,
    to: ROUTER,
    value: BigInt(10) ** BigInt(16),
    data: DATA,
    chainId: FORK,
  };
  const wallet = (answer: unknown = HASH) =>
    createFakeWallet({ respond: (m) => (m === "eth_sendTransaction" ? answer : undefined) });

  it("sends exactly one request with exactly these fields, and returns the lower-case hash", async () => {
    const w = wallet(HASH.toUpperCase().replace("0X", "0x"));
    await expect(rpc.sendVerifiedBuy(w.provider, good)).resolves.toBe(HASH);
    expect(w.calls).toEqual([
      {
        method: "eth_sendTransaction",
        params: [
          {
            from: A.toLowerCase(),
            to: ROUTER,
            value: "0x2386f26fc10000",
            data: DATA,
            chainId: "0x7a69",
          },
        ],
      },
    ]);
  });

  it.each([
    ["another target", { to: `0x${"11".repeat(20)}` }],
    ["zero value", { value: BigInt(0) }],
    ["more than the policy ceiling", { value: BigInt(10) ** BigInt(19) + BigInt(1) }],
    ["a short calldata", { data: DATA.slice(0, -2) }],
    ["another selector", { data: `0x12345678${DATA.slice(10)}` }],
    ["upper-case calldata", { data: DATA.replace("0x3593564c", "0x3593564C") }],
    ["Base mainnet", { chainId: BigInt(8453) }],
    ["chain id zero", { chainId: BigInt(0) }],
    ["a sender that is not an address", { from: "0x1234" as `0x${string}` }],
  ])("refuses %s before the wallet is asked", async (_label, patch) => {
    const w = wallet();
    await expect(rpc.sendVerifiedBuy(w.provider, { ...good, ...patch })).rejects.toBeInstanceOf(
      rpc.BuyRefusedError,
    );
    expect(w.calls).toEqual([]);
  });

  it("an answer that is not a hash is not a refusal: the wallet was asked", async () => {
    const w = wallet("0x1234");
    const error = await rpc.sendVerifiedBuy(w.provider, good).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WalletDataError);
    expect(error).not.toBeInstanceOf(rpc.BuyRefusedError);
    expect(w.calls).toHaveLength(1);
  });

  it("passes a wallet rejection through unchanged (classified by code), and never retries", async () => {
    const w = createFakeWallet({ reject: { eth_sendTransaction: { code: 4001 } } });
    const error = await rpc.sendVerifiedBuy(w.provider, good).catch((e: unknown) => e);
    expect(walletErrorKind(error)).toBe("rejected");
    expect(w.calls).toHaveLength(1);
  });
  it("sends on Base mainnet only with network base and chain id 8453", async () => {
    const w = wallet();
    await expect(
      rpc.sendVerifiedBuy(w.provider, { ...good, chainId: BigInt(8453), network: "base" }),
    ).resolves.toBe(HASH);
    expect((w.calls[0].params as { chainId: string }[])[0].chainId).toBe("0x2105");
  });

  it.each([
    ["8453 without network base", { chainId: BigInt(8453) }],
    ["8453 with network fork", { chainId: BigInt(8453), network: "fork" as const }],
    ["network base on the fork's chain", { network: "base" as const }],
    ["network base on chain 1", { chainId: BigInt(1), network: "base" as const }],
    [
      "network base above the ceiling",
      {
        chainId: BigInt(8453),
        network: "base" as const,
        value: BigInt(10) ** BigInt(19) + BigInt(1),
      },
    ],
    [
      "network base to another target",
      { chainId: BigInt(8453), network: "base" as const, to: `0x${"11".repeat(20)}` },
    ],
  ])("refuses %s before the wallet is asked", async (_label, patch) => {
    const w = wallet();
    await expect(rpc.sendVerifiedBuy(w.provider, { ...good, ...patch })).rejects.toBeInstanceOf(
      rpc.BuyRefusedError,
    );
    expect(w.calls).toEqual([]);
  });
});

describe("sell sends (Phase 4.5b PR C: local fork only, exact approvals, no signatures)", () => {
  const ROUTER = "0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40";
  const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
  const TOKEN = "0x1111111111111111111111111111111111111111";
  const FORK = BigInt(31337);
  const HASH = `0x${"ab".repeat(32)}`;
  const AMOUNT = BigInt(10) ** BigInt(21);
  const w = (n: bigint) => n.toString(16).padStart(64, "0");
  const aw = (a: string) => `${"0".repeat(24)}${a.slice(2).toLowerCase()}`;
  /** A 35-word execute() body with only the words the wallet module checks set. */
  const sellData = (patch: Record<number, string> = {}) => {
    const words = Array.from({ length: 35 }, () => "0".repeat(64));
    words[19] = aw(TOKEN);
    words[24] = w(AMOUNT);
    words[30] = aw(TOKEN);
    words[31] = w(AMOUNT);
    for (const [i, v] of Object.entries(patch)) words[Number(i)] = v;
    return `0x3593564c${words.join("")}`;
  };
  const wallet = () =>
    createFakeWallet({ respond: (m) => (m === "eth_sendTransaction" ? HASH : undefined) });
  const sell = {
    from: A as `0x${string}`,
    to: ROUTER,
    token: TOKEN,
    data: sellData(),
    chainId: FORK,
  };

  it("sends one sell to the pinned router with value zero", async () => {
    const f = wallet();
    await expect(rpc.sendVerifiedSell(f.provider, sell)).resolves.toBe(HASH);
    expect(f.calls).toEqual([
      {
        method: "eth_sendTransaction",
        params: [
          { from: A.toLowerCase(), to: ROUTER, value: "0x0", data: sell.data, chainId: "0x7a69" },
        ],
      },
    ]);
  });

  it.each([
    ["another target", { to: TOKEN }],
    ["Base mainnet", { chainId: BigInt(8453) }],
    ["a buy (ETH in)", { data: sellData({ 23: w(BigInt(1)) }) }],
    ["another token in the pool key", { data: sellData({ 19: aw(`0x${"22".repeat(20)}`) }) }],
    ["a non-ETH currency0", { data: sellData({ 18: aw(TOKEN) }) }],
    ["settling another currency", { data: sellData({ 30: aw(`0x${"22".repeat(20)}`) }) }],
    ["a settle cap above the amount", { data: sellData({ 31: w(AMOUNT + BigInt(1)) }) }],
    ["taking a currency other than ETH", { data: sellData({ 33: aw(TOKEN) }) }],
    ["a zero amount", { data: sellData({ 24: w(BigInt(0)), 31: w(BigInt(0)) }) }],
    ["a short calldata", { data: sellData().slice(0, -2) }],
    ["another selector", { data: `0x12345678${sellData().slice(10)}` }],
    ["a token that is not an address", { token: "0x12" }],
  ])("refuses a sell with %s before the wallet is asked", async (_l, patch) => {
    const f = wallet();
    await expect(rpc.sendVerifiedSell(f.provider, { ...sell, ...patch })).rejects.toBeInstanceOf(
      rpc.BuyRefusedError,
    );
    expect(f.calls).toEqual([]);
  });

  const tokenApproval = { from: A as `0x${string}`, token: TOKEN, amount: AMOUNT, chainId: FORK };

  it("builds the exact token approval of Permit2 itself", async () => {
    const f = wallet();
    await expect(rpc.sendTokenApproval(f.provider, tokenApproval)).resolves.toBe(HASH);
    expect(f.calls).toEqual([
      {
        method: "eth_sendTransaction",
        params: [
          {
            from: A.toLowerCase(),
            to: TOKEN,
            value: "0x0",
            data: `0x095ea7b3${aw(PERMIT2)}${w(AMOUNT)}`,
            chainId: "0x7a69",
          },
        ],
      },
    ]);
  });

  it.each([
    ["zero", { amount: BigInt(0) }],
    ["unlimited", { amount: (BigInt(1) << BigInt(256)) - BigInt(1) }],
    ["Permit2 as the token", { token: PERMIT2 }],
    ["the router as the token", { token: ROUTER }],
    ["Base mainnet", { chainId: BigInt(8453) }],
  ])("refuses a token approval for %s", async (_l, patch) => {
    const f = wallet();
    await expect(
      rpc.sendTokenApproval(f.provider, { ...tokenApproval, ...patch }),
    ).rejects.toBeInstanceOf(rpc.BuyRefusedError);
    expect(f.calls).toEqual([]);
  });

  const NOW = 1_800_000_000;
  const permit = {
    from: A as `0x${string}`,
    token: TOKEN,
    amount: AMOUNT,
    expiration: NOW + 1_800,
    chainId: FORK,
    nowSeconds: NOW,
  };

  it("builds the exact Permit2 approval of the pinned router itself", async () => {
    const f = wallet();
    await expect(rpc.sendPermit2Approval(f.provider, permit)).resolves.toBe(HASH);
    expect(f.calls).toEqual([
      {
        method: "eth_sendTransaction",
        params: [
          {
            from: A.toLowerCase(),
            to: PERMIT2,
            value: "0x0",
            data: `0x87517c45${aw(TOKEN)}${aw(ROUTER)}${w(AMOUNT)}${w(BigInt(NOW + 1_800))}`,
            chainId: "0x7a69",
          },
        ],
      },
    ]);
  });

  it.each([
    ["zero", { amount: BigInt(0) }],
    ["Permit2's unlimited value", { amount: (BigInt(1) << BigInt(160)) - BigInt(1) }],
    ["an expiry in the past", { expiration: NOW }],
    ["an expiry far beyond 30 minutes", { expiration: NOW + 1_800 + 301 }],
    ["a fractional clock", { nowSeconds: NOW + 0.5 }],
    ["Permit2 as the token", { token: PERMIT2 }],
    ["Base mainnet", { chainId: BigInt(8453) }],
  ])("refuses a Permit2 approval with %s", async (_l, patch) => {
    const f = wallet();
    await expect(
      rpc.sendPermit2Approval(f.provider, { ...permit, ...patch }),
    ).rejects.toBeInstanceOf(rpc.BuyRefusedError);
    expect(f.calls).toEqual([]);
  });
  // PR #33 follow-up (M-2): the two revocations can only ever set zero.
  const revoke = { from: A as `0x${string}`, token: TOKEN, chainId: FORK };

  it("builds the token approval revocation (Permit2 back to zero) itself", async () => {
    const f = wallet();
    await expect(rpc.sendTokenRevoke(f.provider, revoke)).resolves.toBe(HASH);
    expect(f.calls).toEqual([
      {
        method: "eth_sendTransaction",
        params: [
          {
            from: A.toLowerCase(),
            to: TOKEN,
            value: "0x0",
            data: `0x095ea7b3${aw(PERMIT2)}${w(BigInt(0))}`,
            chainId: "0x7a69",
          },
        ],
      },
    ]);
  });

  it("builds the Permit2 revocation (amount 0, expiration 0) of the pinned router itself", async () => {
    const f = wallet();
    await expect(rpc.sendPermit2Revoke(f.provider, revoke)).resolves.toBe(HASH);
    expect(f.calls).toEqual([
      {
        method: "eth_sendTransaction",
        params: [
          {
            from: A.toLowerCase(),
            to: PERMIT2,
            value: "0x0",
            data: `0x87517c45${aw(TOKEN)}${aw(ROUTER)}${w(BigInt(0))}${w(BigInt(0))}`,
            chainId: "0x7a69",
          },
        ],
      },
    ]);
  });

  it("revocations take no amount or expiry: extra fields are ignored, still zero", async () => {
    const f = wallet();
    const sneaky = { ...revoke, amount: AMOUNT, expiration: NOW + 1_800 } as typeof revoke;
    await rpc.sendTokenRevoke(f.provider, sneaky);
    await rpc.sendPermit2Revoke(f.provider, sneaky);
    const data = f.calls.map((c) => (c.params as { data: string }[])[0].data);
    expect(data[0].endsWith(w(BigInt(0)))).toBe(true);
    expect(data[1].endsWith(`${w(BigInt(0))}${w(BigInt(0))}`)).toBe(true);
  });

  it.each([
    ["Permit2 as the token", { token: PERMIT2 }],
    ["the router as the token", { token: ROUTER }],
    ["a token that is not an address", { token: "0x12" }],
    ["a sender that is not an address", { from: "0x12" as `0x${string}` }],
    ["Base mainnet", { chainId: BigInt(8453) }],
    ["chain id zero", { chainId: BigInt(0) }],
  ])("refuses both revocations with %s", async (_l, patch) => {
    const f = wallet();
    await expect(rpc.sendTokenRevoke(f.provider, { ...revoke, ...patch })).rejects.toBeInstanceOf(
      rpc.BuyRefusedError,
    );
    await expect(rpc.sendPermit2Revoke(f.provider, { ...revoke, ...patch })).rejects.toBeInstanceOf(
      rpc.BuyRefusedError,
    );
    expect(f.calls).toEqual([]);
  });

  describe("Base mainnet (owner decision 2026-12-16): only with network base, only on 8453", () => {
    const BASE = BigInt(8453);
    const senders = [
      ["the sell", (p: object) => rpc.sendVerifiedSell(wallet0.provider, { ...sell, ...p })],
      [
        "the token approval",
        (p: object) => rpc.sendTokenApproval(wallet0.provider, { ...tokenApproval, ...p }),
      ],
      [
        "the Permit2 approval",
        (p: object) => rpc.sendPermit2Approval(wallet0.provider, { ...permit, ...p }),
      ],
      [
        "the token revocation",
        (p: object) => rpc.sendTokenRevoke(wallet0.provider, { ...revoke, ...p }),
      ],
      [
        "the Permit2 revocation",
        (p: object) => rpc.sendPermit2Revoke(wallet0.provider, { ...revoke, ...p }),
      ],
    ] as const;
    let wallet0 = wallet();
    beforeEach(() => {
      wallet0 = wallet();
    });

    it.each(senders)("%s goes out on Base with network base, chain id 0x2105", async (_l, send) => {
      await expect(send({ chainId: BASE, network: "base" })).resolves.toBe(HASH);
      expect(wallet0.calls).toHaveLength(1);
      expect((wallet0.calls[0].params as { chainId: string }[])[0].chainId).toBe("0x2105");
    });

    it.each(senders)("%s is still refused on 8453 without network base", async (_l, send) => {
      await expect(send({ chainId: BASE })).rejects.toBeInstanceOf(rpc.BuyRefusedError);
      await expect(send({ chainId: BASE, network: "fork" })).rejects.toBeInstanceOf(
        rpc.BuyRefusedError,
      );
      expect(wallet0.calls).toEqual([]);
    });

    it.each(senders)("%s with network base is refused on any other chain", async (_l, send) => {
      for (const chainId of [FORK, BigInt(1), BigInt(0), BigInt(84532)]) {
        await expect(send({ chainId, network: "base" })).rejects.toBeInstanceOf(
          rpc.BuyRefusedError,
        );
      }
      await expect(send({ chainId: BASE, network: "mainnet" })).rejects.toBeInstanceOf(
        rpc.BuyRefusedError,
      );
      expect(wallet0.calls).toEqual([]);
    });

    it("every other check still holds on Base: an unlimited approval or a tampered sell is refused", async () => {
      const base = { chainId: BASE, network: "base" as const };
      const UINT256_MAX = (BigInt(1) << BigInt(256)) - BigInt(1);
      const UINT160_MAX = (BigInt(1) << BigInt(160)) - BigInt(1);
      for (const attempt of [
        () =>
          rpc.sendTokenApproval(wallet0.provider, {
            ...tokenApproval,
            ...base,
            amount: UINT256_MAX,
          }),
        () =>
          rpc.sendTokenApproval(wallet0.provider, { ...tokenApproval, ...base, amount: BigInt(0) }),
        () =>
          rpc.sendPermit2Approval(wallet0.provider, { ...permit, ...base, amount: UINT160_MAX }),
        () =>
          rpc.sendPermit2Approval(wallet0.provider, {
            ...permit,
            ...base,
            expiration: NOW + 7_200,
          }),
        () =>
          rpc.sendTokenApproval(wallet0.provider, { ...tokenApproval, ...base, token: PERMIT2 }),
        () => rpc.sendVerifiedSell(wallet0.provider, { ...sell, ...base, to: TOKEN }),
        () =>
          rpc.sendVerifiedSell(wallet0.provider, {
            ...sell,
            ...base,
            data: sellData({ 33: aw(TOKEN) }),
          }),
      ]) {
        await expect(attempt()).rejects.toBeInstanceOf(rpc.BuyRefusedError);
      }
      expect(wallet0.calls).toEqual([]);
    });
  });
});
