/**
 * Self-tests for the guard detectors: each fixture reproduces a bypass that the original
 * regex-based guards missed (found in the Phase 0 review). If a detector stops catching one,
 * these fail, so the guards cannot silently go blind.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  exportedNames,
  findServerLeak,
  bannedWalletPackage,
  forbiddenPatternHits,
  walletBoundaryViolations,
  walletRpcModuleViolations,
  serverRpcModuleViolations,
  simulateTransactionViolations,
  sealSimulationViolations,
  testingImportViolations,
  tradeAbiViolations,
  TRADE_EXECUTE_SIGNATURE,
  tradeExecutionViolations,
  viemImportViolations,
  undeclaredImportViolations,
  packageRoot,
  importSpecifiers,
  SERVER_RPC_FILE,
  isClientModule,
  isPageFile,
  callsPageLoader,
  dataComponentViolations,
  loaderViolations,
  pageViolations,
  taxNoteViolations,
  nextConfigLeaks,
  parse,
  routeViolations,
  usesServerActions,
} from "./guards";

const ok = `import { protectedGet } from "@/server/security/api";
export const GET = protectedGet(async () => Response.json({}), { limit: 1, windowMs: 1 });
export const dynamic = "force-dynamic";`;

describe("routeViolations", () => {
  it("accepts a compliant route", () => {
    expect(routeViolations(ok)).toEqual([]);
  });
  it.each([
    ["export const POST", `${ok}\nexport const POST = () => new Response()`],
    ["export async function PUT", `${ok}\nexport async function PUT() { return new Response() }`],
    ["aliased export", `${ok}\nconst h = () => new Response(); export { h as DELETE }`],
    ["star re-export", `${ok}\nexport * from "./other"`],
    ["destructured export", `${ok}\nexport const { PATCH } = handlers`],
    ["default export", `${ok}\nexport default function x() {}`],
    ["GET not wrapped", `export const GET = async () => Response.json({})`],
    ["GET function declaration", `export async function GET() { return Response.json({}) }`],
    [
      "protectedGet only mentioned in a comment",
      `// protectedGet(\nexport const GET = async () => new Response()`,
    ],
    ["no GET", `export const dynamic = "force-dynamic"`],
  ])("rejects: %s", (_n, code) => {
    expect(routeViolations(code).length).toBeGreaterThan(0);
  });
  it("sees a route written in .js", () => {
    expect(routeViolations(`export function POST(){}`, "route.js").length).toBeGreaterThan(0);
  });
});

describe("exportedNames", () => {
  it("uses the exported name of an alias", () => {
    expect([...exportedNames(parse(`const a=1; export { a as POST }`))]).toEqual(["POST"]);
  });
});

describe("directives", () => {
  it("detects use client after leading comments", () => {
    expect(isClientModule(parse(`// note\n/* x */\n"use client";\nexport const a = 1`))).toBe(true);
  });
  it("detects use client with single quotes", () => {
    expect(isClientModule(parse(`'use client'\nexport const a = 1`))).toBe(true);
  });
  it("ignores a string that is not a directive", () => {
    expect(isClientModule(parse(`import x from "y";\n"use client";`))).toBe(false);
  });
  it("detects file-level and inline use server", () => {
    expect(usesServerActions(parse(`"use server"; export async function a(){}`))).toBe(true);
    expect(usesServerActions(parse(`export async function a(){ "use server"; }`))).toBe(true);
    expect(usesServerActions(parse(`export const a = 1`))).toBe(false);
  });
});

describe("findServerLeak", () => {
  const files: Record<string, string> = {};
  const read = (f: string) => files[f] ?? "";
  const dir = mkdtempSync(join(tmpdir(), "guards-"));
  mkdirSync(join(dir, "lib"), { recursive: true });
  const put = (name: string, code: string) => {
    const p = join(dir, name);
    files[p] = code;
    writeFileSync(p, code);
    return p;
  };

  it("finds a leak through a relative re-export chain", () => {
    put("lib/secret.ts", `import "server-only"; export const k = 1;`);
    put("lib/barrel.ts", `export * from "./secret";`);
    const client = put("client.tsx", `"use client"; import { k } from "./lib/barrel";`);
    const chain = findServerLeak(client, read);
    expect(chain?.[chain.length - 1]).toMatch(/secret\.ts$/);
  });
  it("flags a direct server-only import", () => {
    const client = put("c2.tsx", `"use client"; import "server-only";`);
    expect(findServerLeak(client, read)).not.toBeNull();
  });
  it("does not flag a clean client graph", () => {
    put("lib/pure.ts", `export const a = 1;`);
    const client = put(
      "c3.tsx",
      `"use client"; import { a } from "./lib/pure"; import React from "react";`,
    );
    expect(findServerLeak(client, read)).toBeNull();
  });
  it("terminates on import cycles", () => {
    put("lib/a.ts", `import "./b";`);
    put("lib/b.ts", `import "./a";`);
    const client = put("c4.tsx", `"use client"; import "./lib/a";`);
    expect(findServerLeak(client, read)).toBeNull();
  });
});

describe("forbiddenPatternHits", () => {
  it.each([
    "el.innerHTML = x",
    "el.outerHTML = x",
    "el.insertAdjacentHTML('beforeend', x)",
    "document.write(x)",
    "document . writeln (x)",
    "<iframe srcDoc={x} />".replace("srcDoc", "srcdoc"),
    "range.createContextualFragment(x)",
    "eval(x)",
    "new Function('a', x)",
    "Function('return 1')()",
    "setTimeout('x()', 1)",
    "const k = process.env.NEXT_PUBLIC_KEY",
    "localStorage.setItem('a','b')",
    "document.cookie = 'a=b'",
    "const mnemonic = 1",
  ])("flags %s", (code) => {
    expect(forbiddenPatternHits(code).length).toBeGreaterThan(0);
  });
  it.each(["const protectedGet = 1", "const f = myFunction(1)", "setTimeout(() => {}, 1)"])(
    "does not flag %s",
    (code) => {
      expect(forbiddenPatternHits(code)).toEqual([]);
    },
  );
});

describe("walletBoundaryViolations", () => {
  const ALLOWED = ["eth_chainId", "eth_accounts"];
  const v = (code: string, file = "src/components/x.tsx") =>
    walletBoundaryViolations(code, file, ALLOWED);
  it.each([
    `const m = "eth_sendTransaction"`,
    "const m = `personal_sign`",
    `const m = "wallet_addEthereumChain"`,
    `const m = "eth_" + "sendTransaction"`,
    "const m = `eth_${x}`",
    `p.request({ method: m })`,
    `p["request"]({ method: m })`,
    `p.sendAsync(x)`,
    `const p = window.ethereum`,
    `const p = window["ethereum"]`,
  ])("flags %s outside the wallet module", (code) => {
    expect(v(code).length).toBeGreaterThan(0);
  });
  it("flags a method that is not on the allowlist, even inside the wallet RPC module", () => {
    expect(v(`const a = "eth_chainId"`, "src/lib/wallet/rpc.ts")).toEqual([]);
    expect(v(`const a = "eth_getBalance"`, "src/lib/wallet/rpc.ts")).toHaveLength(1);
    expect(v(`const a = "eth_sendTransaction"`, "src/lib/wallet/rpc.ts")).toHaveLength(1);
  });
  it("allows provider calls only in the RPC module, and window.ethereum anywhere in the wallet folder", () => {
    expect(v(`p.request({ method })`, "src/lib/wallet/rpc.ts")).toEqual([]);
    expect(v(`p.request({ method })`, "src/lib/wallet/controller.ts")).toHaveLength(1);
    expect(v(`const p = win.ethereum`, "src/lib/wallet/discovery.ts")).toEqual([]);
    expect(v(`const p = win.ethereum`)).toHaveLength(1);
  });
  it("ignores names in comments and unrelated code", () => {
    expect(
      v(`// eth_sendTransaction is forbidden\nconst x = request.nextUrl; const y = a.b()`),
    ).toEqual([]);
    expect(v(`const label = "ethics_policy"`)).toEqual([]);
  });
  it("flags banned wallet packages", () => {
    for (const n of [
      "wagmi",
      "@wagmi/core",
      "@walletconnect/ethereum-provider",
      "ethers",
      "web3",
      "@reown/appkit",
      "@web3modal/wagmi",
    ])
      expect(bannedWalletPackage(n), n).toBe(true);
    for (const n of ["next", "react", "zod", "viem"]) expect(bannedWalletPackage(n), n).toBe(false);
  });
});

describe("walletBoundaryViolations: generic access", () => {
  const ALLOWED = ["eth_chainId", "eth_accounts"];
  const v = (code: string, file = "src/components/x.tsx") =>
    walletBoundaryViolations(code, file, ALLOWED);
  it.each([
    `import { walletRequest } from "@/lib/wallet/rpc"`,
    `walletRequest(p, m)`,
    `const f = callToken`,
    `import { WALLET_METHODS } from "@/lib/wallet/rpc"`,
    `const m = WALLET_METHODS[5]`,
    `const m = WALLET_METHODS.at(-1)`,
    `const { 5: m } = WALLET_METHODS`,
    `import * as rpc from "@/lib/wallet/rpc"`,
    `import * as rpc from "./rpc"`,
    `import { somethingNew } from "./rpc"`,
    `import { requestAccounts as a, mystery } from "@/lib/wallet/rpc"`,
  ])("flags %s outside the RPC module", (code) => {
    expect(v(code, "src/lib/wallet/controller.ts").length).toBeGreaterThan(0);
  });
  it("flags indexing the method list even inside the RPC module", () => {
    expect(v(`const m = WALLET_METHODS[5]`, "src/lib/wallet/rpc.ts")).toHaveLength(1);
    expect(v(`const m = WALLET_METHODS.map(x => x)`, "src/lib/wallet/rpc.ts")).toHaveLength(1);
    expect(v(`(WALLET_METHODS as readonly string[]).includes(m)`, "src/lib/wallet/rpc.ts")).toEqual(
      [],
    );
  });
  it("allows importing the approved reads", () => {
    expect(
      v(
        `import { requestAccounts, readTokenBalance, type Eip1193Provider } from "@/lib/wallet/rpc"`,
        "src/lib/wallet/controller.ts",
      ),
    ).toEqual([]);
  });
});

describe("walletRpcModuleViolations", () => {
  const base = `
    const WALLET_METHODS = ["eth_call"] as const;
    async function send(p: P, method: string, params?: unknown[]) { return p.request({ method, params }); }
    async function callToken(p: P, token: string) { return send(p, "eth_call", [token]); }
    export async function readTokenBalance(p: P, t: string) { return callToken(p, t); }
    export async function readTokenDecimals(p: P, t: string) { return callToken(p, t); }
    export async function getChainId(p: P) { return send(p, "eth_chainId"); }
    export const BASE_CHAIN_ID_HEX = "0x2105";
  `;
  const v = (code: string) => walletRpcModuleViolations(code);
  it("accepts the expected shape", () => {
    expect(v(base)).toEqual([]);
  });
  it.each([
    [
      "an exported generic wrapper",
      `${base}\nexport async function walletRequest(p: P, m: string) { return send(p, m); }`,
    ],
    ["exporting send", `${base}\nexport { send };`],
    ["exporting callToken", `${base}\nexport { callToken };`],
    ["a renamed re-export", `${base}\nexport { send as rpc };`],
    ["export *", `${base}\nexport * from "./other";`],
    ["a default export", `${base}\nexport default send;`],
    ["an unlisted export", `${base}\nexport function brandNew() {}`],
    ["an exported const alias", `${base}\nexport const go = send;`],
    ["a non-literal method", `${base}\nasync function x(p: P, m: string) { return send(p, m); }`],
    ["a computed method", `${base}\nasync function x(p: P) { return send(p, WALLET_METHODS[0]); }`],
    [
      "eth_call from another function",
      `${base}\nexport async function getChainId2(p: P) { return send(p, "eth_call"); }`,
    ],
    [
      "callToken from another function",
      `${base}\nexport async function other(p: P) { return callToken(p, "0x"); }`,
    ],
    ["send stored in a variable", `${base}\nconst s = send;`],
    ["callToken passed as an argument", `${base}\nvoid [1].map(callToken);`],
  ])("flags %s", (_name, code) => {
    expect(v(code).length).toBeGreaterThan(0);
  });
});

describe("nextConfigLeaks", () => {
  it("flags env and publicRuntimeConfig", () => {
    expect(nextConfigLeaks(`export default { env: { A: "1" } }`).length).toBeGreaterThan(0);
    expect(nextConfigLeaks(`export default { publicRuntimeConfig: {} }`).length).toBeGreaterThan(0);
    expect(nextConfigLeaks(`export default { reactStrictMode: true }`)).toEqual([]);
  });
});

describe("pageViolations", () => {
  const good = `import { guardPage } from "@/server/security/page-guard";
import { loadDiscover } from "@/server/pages/discover";
export default async function Page() { const g = await guardPage(); await loadDiscover(g.access, {}); }`;
  it("accepts guard-then-load", () => expect(pageViolations(good)).toEqual([]));
  it("rejects a loader called before the guard", () => {
    const code = good.replace(
      "const g = await guardPage(); await loadDiscover(g.access, {});",
      "await loadDiscover({} as never, {}); await guardPage();",
    );
    expect(pageViolations(code).join()).toContain("before guardPage");
  });
  it("rejects a page that never calls the guard", () => {
    const code = `import { loadDiscover } from "@/server/pages/discover";\nexport default async function P() { await loadDiscover({} as never, {}); }`;
    expect(pageViolations(code).join()).toContain("0 times");
  });
  it("rejects calling the guard twice (the request would be counted twice)", () => {
    expect(
      pageViolations(
        good.replace(
          "const g = await guardPage();",
          "await guardPage(); const g = await guardPage();",
        ),
      ).join(),
    ).toContain("2 times");
  });
  it("rejects a page that imports the provider directly", () => {
    expect(
      pageViolations(
        `import { getTokenProvider } from "@/server/providers";\nexport default function P(){}`,
      ).join(),
    ).toContain("directly");
  });
  it("rejects importing a provider submodule", () => {
    expect(
      pageViolations(
        `import x from "@/server/providers/clanker/provider";\nexport default function P(){}`,
      ).length,
    ).toBe(1);
  });
  it("ignores pages that read no data", () => {
    expect(pageViolations(`export default function P(){ return null }`)).toEqual([]);
  });
  it("counts share-card images as pages, so they must guard too", () => {
    expect(isPageFile("src/app/most-wanted/opengraph-image.tsx")).toBe(true);
    expect(isPageFile("src/app/token/[address]/twitter-image.tsx")).toBe(true);
    expect(isPageFile("src/app/token/[address]/page.tsx")).toBe(true);
    expect(isPageFile("src/app/api/x/opengraph-image.tsx")).toBe(false);
    expect(isPageFile("src/server/og/cards.tsx")).toBe(false);
  });
});

describe("loaderViolations", () => {
  it("accepts a loader that takes PageAccess first", () => {
    expect(
      loaderViolations(`export async function loadX(_access: PageAccess, q: string) {}`),
    ).toEqual([]);
  });
  it("rejects a loader without it, or with it in the wrong place", () => {
    expect(loaderViolations(`export async function loadX(q: string) {}`).length).toBe(1);
    expect(
      loaderViolations(`export async function loadX(q: string, _a: PageAccess) {}`).length,
    ).toBe(1);
    expect(loaderViolations(`export async function loadX() {}`).length).toBe(1);
  });
  it("ignores helpers that are not loaders", () => {
    expect(loaderViolations(`export function parseX(q: string) {}`)).toEqual([]);
  });
});

describe("taxNoteViolations", () => {
  it("accepts tax shown with TaxNote or TAX_NOTE", () => {
    expect(
      taxNoteViolations(
        `import { TaxNote } from "./tax-note"; export const a = (t) => <p>{t.tax}<TaxNote /></p>;`,
      ),
    ).toEqual([]);
    expect(
      taxNoteViolations(
        `import { TAX_NOTE } from "@/lib/site"; export const a = (t) => t.tax && TAX_NOTE;`,
      ),
    ).toEqual([]);
  });
  it("rejects reading .tax without the note", () => {
    expect(taxNoteViolations(`export const a = (t) => <p>{t.tax.buyPercent}</p>;`).length).toBe(1);
  });
  it("rejects rendering TaxBadge without the note", () => {
    expect(
      taxNoteViolations(
        `import { TaxBadge } from "./tax-badge"; export const a = () => <TaxBadge tax={null} />;`,
      ).length,
    ).toBe(1);
  });
  it("ignores files that do not show tax", () => {
    expect(taxNoteViolations(`export const a = () => <p>hi</p>;`)).toEqual([]);
  });
});

describe("dataComponentViolations (page-level data components, not just page.tsx)", () => {
  const APP = "/repo/src/app/discover-results.tsx";
  const good = `import type { PageAccess } from "@/server/security/page-guard";
import { loadDiscover } from "@/server/pages/discover";
export async function R({ access }: { access: PageAccess }) { await loadDiscover(access, {} as never); }`;
  it("accepts a src/app data component that receives PageAccess", () => {
    expect(dataComponentViolations(good, APP)).toEqual([]);
    expect(callsPageLoader(good, APP)).toBe(true);
  });
  it("rejects a data component outside src/app (components must receive props)", () => {
    expect(dataComponentViolations(good, "/repo/src/components/token/x.tsx").join()).toContain(
      "outside src/app",
    );
  });
  it("rejects a loader call without the guard's proof", () => {
    const code = good.replace(
      'import type { PageAccess } from "@/server/security/page-guard";\n',
      "",
    );
    expect(dataComponentViolations(code, APP).join()).toContain("PageAccess");
  });
  it("rejects a component that calls guardPage itself", () => {
    const code = `import { guardPage, type PageAccess } from "@/server/security/page-guard";
import { loadDiscover } from "@/server/pages/discover";
export async function R() { const g = await guardPage(); await loadDiscover(g.access as PageAccess, {} as never); }`;
    expect(dataComponentViolations(code, APP).join()).toContain("calls guardPage");
  });
  it("rejects a runtime provider import, in a component or a layout", () => {
    for (const spec of [
      "@/server/providers",
      "@/server/providers/clanker/provider",
      "@/server/providers/index",
    ]) {
      expect(
        dataComponentViolations(`import { x } from "${spec}";\nexport const y = x;`, APP).length,
        spec,
      ).toBe(1);
    }
  });
  it("allows type-only provider imports and the fixture banner flag", () => {
    expect(
      dataComponentViolations(
        `import type { Token } from "@/server/providers/types";
import { type Token as T2 } from "@/server/providers/clanker/provider";
import { isFixtureMode } from "@/server/providers/fixture-mode";
export const z = isFixtureMode;`,
        APP,
      ),
    ).toEqual([]);
  });
  it("ignores a file that loads nothing", () => {
    expect(dataComponentViolations(`export const A = () => null;`, APP)).toEqual([]);
    expect(callsPageLoader(`export const A = () => null;`, APP)).toBe(false);
  });
  it("a page that renders a data component must still guard exactly once", () => {
    const page = `import { DiscoverResults } from "./discover-results";\nexport default function P(){ return null }`;
    expect(pageViolations(page, "page.tsx")).toEqual([]); // imports no loader itself...
    expect(pageViolations(page, "page.tsx", { rendersDataComponent: true }).join()).toContain(
      "0 times",
    ); // ...but renders data, so it must call guardPage()
  });
});

describe("walletBoundaryViolations: the server chain reader", () => {
  const ALLOWED = ["eth_chainId"];
  const v = (code: string, file: string) => walletBoundaryViolations(code, file, ALLOWED);
  it("lets only the server chain reader name its read methods", () => {
    for (const m of [
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_call",
      "eth_getBalance",
      "eth_getTransactionCount",
    ])
      expect(v(`post(u, "${m}", [])`, SERVER_RPC_FILE), m).toEqual([]);
  });
  it.each([
    "eth_sendRawTransaction",
    "eth_sendTransaction",
    "eth_sign",
    "eth_signTypedData_v4",
    "personal_sign",
    "eth_requestAccounts",
    "wallet_addEthereumChain",
    // eth_getBalance and eth_getTransactionCount are on the list since PR C (D8, read-only);
    // other state reads that no trade job needs are still refused.
    "eth_getStorageAt",
    "eth_getProof",
  ])("refuses %s in the server chain reader", (m) => {
    expect(v(`post(u, "${m}", [])`, SERVER_RPC_FILE)).toHaveLength(1);
  });
  it("still refuses every method name anywhere else on the server", () => {
    expect(v(`const m = "eth_call"`, "src/server/trade/resolve.ts")).toHaveLength(1);
    expect(v(`const m = "eth_getCode"`, "src/server/providers/x.ts")).toHaveLength(1);
  });
});

describe("serverRpcModuleViolations", () => {
  const base = `
    const METHODS = ["eth_chainId", "eth_call"] as const;
    async function post(url, method, params) { return fetch(url); }
    export function createChainReader() { return post("u", "eth_call", []); }
  `;
  const v = (code: string) => serverRpcModuleViolations(code);
  it("accepts the expected shape", () => {
    expect(v(base)).toEqual([]);
    expect(
      v(`${base}\nexport interface ChainRpcOptions {}\nexport const DEFAULT_RPC_OPTIONS = {};`),
    ).toEqual([]);
  });
  it.each([
    ["a generic export", `${base}\nexport function request() {}`],
    ["exporting post", `${base}\nexport { post };`],
    ["a renamed re-export", `${base}\nexport { post as rpc };`],
    ["export *", `${base}\nexport * from "./other";`],
    ["a default export", `${base}\nexport default post;`],
    ["a non-literal method", base + `\nfunction f(m) { return post("u", m, []); }`],
    [
      "a method outside the read list",
      base + `\nfunction f() { return post("u", "eth_sendRawTransaction", []); }`,
    ],
    ["post used as a value", base + `\nconst p = post;`],
    ["indexing the method list", base + `\nconst m = METHODS[1];`],
  ])("flags %s", (_n, code) => {
    expect(v(code).length).toBeGreaterThan(0);
  });
});

describe("serverRpcModuleViolations: send, postCall and call fields", () => {
  const base = `
    const METHODS = ["eth_chainId", "eth_call"] as const;
    async function send(url, method, params) { return fetch(url); }
    async function post(url, method, params) { return send(url, method, params); }
    async function postCall(url, params) { return send(url, "eth_call", params); }
    export function createChainReader() { return post("u", "eth_call", [{ to, data }, tag]); }
  `;
  const v = (code: string) => serverRpcModuleViolations(code);
  it("accepts post handing its own method parameter to send, and a literal eth_call", () => {
    expect(v(base)).toEqual([]);
  });
  it.each([
    [
      "send called with a non-literal method elsewhere",
      base + `\nfunction f(m) { return send("u", m, []); }`,
    ],
    [
      "send handed the parameter outside post",
      base + `\nfunction g(method) { return send("u", method, []); }`,
    ],
    [
      "send called with a method outside the read list",
      base + `\nfunction f() { return send("u", "eth_sendRawTransaction", []); }`,
    ],
    ["send used as a value", base + `\nconst s = send;`],
    ["postCall used as a value", base + `\nconst c = postCall;`],
    ["a sender field in a call", base + `\nconst c = { to, data, from };`],
    ["a value field in a call", base + `\nconst c = { to, data, value: "0x1" };`],
    ["a gas field in a call", base + `\nconst c = { to, data, gas: "0x1" };`],
    ["a state override", base + `\nconst c = [{ to, data }, tag, { stateOverride: {} }];`],
    ["a quoted field name", base + `\nconst c = { "value": 1 };`],
    ["a shorthand sender", base + `\nconst from = 1; const c = { to, data, from };`],
  ])("flags %s", (_n, code) => {
    expect(v(code).length).toBeGreaterThan(0);
  });
  it.each([
    [
      "a state override of code",
      base + `\nfunction simulationParams() { return { [a]: { code: "0x" } }; }`,
    ],
    ["a state diff", base + `\nfunction simulationParams() { return { stateDiff: {} }; }`],
    [
      "a gas field in the simulation",
      base + `\nfunction simulationParams() { return { from, to, value, data, gas: 1 }; }`,
    ],
    ["storage state", base + `\nconst o = { state: {} };`],
    ["a balance override outside the simulation", base + `\nconst o = { balance: "0x1" };`],
    [
      "a computed string key that names a code override (M1 bypass)",
      base +
        `\nfunction simulationParams(tx) { return [{ from: tx.from }, tag, { [tx.from]: { balance: "0x1", ["code"]: "0x" } }]; }`,
    ],
    [
      "a computed key that is not the sender (M1 bypass)",
      base + `\nfunction simulationParams(tx, k) { return { [k]: { balance: "0x1" } }; }`,
    ],
    [
      "a computed key built from a template (M1 bypass)",
      base + "\nfunction simulationParams(tx) { return { [`code`]: 1 }; }",
    ],
    [
      "a spread that injects a state diff (M1 bypass)",
      base +
        `\nfunction simulationParams(tx) { return { [tx.from]: { ...JSON.parse('{"stateDiff":{}}'), balance: "0x1" } }; }`,
    ],
    [
      "a spread of a variable",
      base + `\nfunction simulationParams(tx, extra) { return { [tx.from]: { ...extra } }; }`,
    ],
    [
      "a shorthand property",
      base +
        `\nfunction simulationParams(tx) { const balance = 1; return { [tx.from]: { balance } }; }`,
    ],
    [
      "element access",
      base + `\nfunction simulationParams(tx) { const o = {}; o["code"] = 1; return o; }`,
    ],
    [
      "Object.assign",
      base + `\nfunction simulationParams(tx) { return Object.assign({}, { code: 1 }); }`,
    ],
    ["a getter", base + `\nfunction simulationParams(tx) { return { get code() { return 1; } }; }`],
    [
      "a tagged-template call (L-A)",
      base + '\nfunction simulationParams(tx) { return JSON.parse`{"code":"0x"}`; }',
    ],
    ["a new expression (L-A)", base + "\nfunction simulationParams(tx) { return new Map(); }"],
    ["an await (L-A)", base + "\nfunction simulationParams(tx) { return await tx; }"],
    [
      "a shadowed tx in a nested arrow (L-A)",
      base +
        "\nfunction simulationParams(tx, tag) { return ((tx) => ({ [tx.from]: { balance: '0x1' } }))({ from: '0xother' }); }",
    ],
    [
      "a local variable named tx (L-A)",
      base +
        "\nfunction simulationParams(tx, tag) { { const tx = { from: 'x' }; return { [tx.from]: { balance: '0x1' } }; } }",
    ],
    [
      "other parameter names (L-A)",
      base + "\nfunction simulationParams(t, tag) { return { [t.from]: { balance: '0x1' } }; }",
    ],
    [
      "a second simulationParams",
      base + `\nfunction simulationParams() {}\nfunction simulationParams() {}`,
    ],
  ])("flags %s", (_n, code) => {
    expect(v(code).length).toBeGreaterThan(0);
  });
  it("requires simulateTransaction to refuse unsealed transactions first (L-A capability)", () => {
    const ok = `const r = { async simulateTransaction(tx) { if (!isVerifiedSimulation(tx)) throw new Error("x"); return 1; } };`;
    expect(v(base + "\n" + ok)).toEqual([]);
    for (const bad of [
      `const r = { async simulateTransaction(tx) { return 1; } };`,
      `const r = { async simulateTransaction(tx) { const a = 1; if (!isVerifiedSimulation(tx)) throw new Error("x"); return a; } };`,
      `const r = { async simulateTransaction(tx) { if (isVerifiedSimulation(tx)) return 1; return 2; } };`,
      `const r = { async simulateTransaction(tx) { if (!isVerifiedSimulation(tx)) throw new Error("x"); return 1; }, async simulateTransaction(tx) { return 2; } };`,
    ]) {
      expect(v(base + "\n" + bad).length, bad).toBeGreaterThan(0);
    }
  });
  it("lets only simulationParams name a sender, value and balance", () => {
    expect(
      v(
        base +
          `\nfunction simulationParams(tx, tag) { return [{ from: tx.from, to: tx.to, value: "0x1", data: tx.data }, tag, { [tx.from]: { balance: "0x2" } }]; }`,
      ),
    ).toEqual([]);
  });
  it("does not mind `to` and `data` or unrelated names", () => {
    expect(v(base + `\nconst c = { to, data, code: 3, message: "x" };`)).toEqual([]);
  });
});

describe("tradeAbiViolations", () => {
  const v = (code: string) => tradeAbiViolations(code);
  it("accepts view functions, and the two eth_call-only exceptions", () => {
    expect(
      v(`const a = parseAbi([
        "function hook() view returns (address)",
        "function tickSpacing() view returns (int24)",
        "function x(uint256 a) pure returns (uint256)",
        "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)",
        "function quoteExactInputSingle(((address currency0) poolKey, bool zeroForOne) params) returns (uint256 amountOut, uint256 gasEstimate)",
      ]);`),
    ).toEqual([]);
  });
  it.each([
    ["approve", `"function approve(address spender, uint256 amount) returns (bool)"`],
    ["transfer", `"function transfer(address to, uint256 amount) returns (bool)"`],
    ["execute without a deadline", `"function execute(bytes commands, bytes[] inputs) payable"`],
    [
      "executeSigned",
      `"function executeSigned(bytes commands, bytes[] inputs, bytes32 intent, bytes32 data, bool verifySender, uint256 nonce, bytes signature, uint256 deadline) payable"`,
    ],
    [
      "an execute with another parameter list",
      `"function execute(bytes commands, bytes[] inputs, uint256 deadline, address to) payable"`,
    ],
    ["permit", `"function permit(address owner, address spender, uint256 value) external"`],
    ["a swap", `"function swap(bytes key, bytes params) returns (int256)"`],
    ["a function with no mutability that is not allowed", `"function withdraw()"`],
    [
      "a quote function that is not the exact-input single",
      `"function quoteExactOutputSingle(bytes p) returns (uint256)"`,
    ],
    ["a signature it cannot parse", `"function (uint256) view"`],
  ])("flags %s", (_n, sig) => {
    expect(v(`const a = parseAbi([${sig}]);`).length).toBeGreaterThan(0);
  });
  it("accepts the Universal Router execute with a deadline, and only that one", () => {
    expect(v(`const a = parseAbi(["${TRADE_EXECUTE_SIGNATURE}"]);`)).toEqual([]);
  });
  it("ignores strings that are not function signatures", () => {
    expect(v(`const a = "approve";\nconst b = "event Transfer(address from)";`)).toEqual([]);
  });
});

describe("tradeExecutionViolations", () => {
  const v = (code: string, file = "src/server/trade/quote.ts") =>
    tradeExecutionViolations(code, file);
  it("accepts ordinary trade code", () => {
    expect(v(`const q = REGISTRY.quoter.address; call(q, data);`)).toEqual([]);
  });
  it("lets only swap.ts, swap-encode.ts (the verifier) and the registry name the pinned router", () => {
    const code = `const r = REGISTRY.universalRouter.address;`;
    expect(v(code, "src/server/trade/swap.ts")).toEqual([]);
    expect(v(code, "src/server/trade/swap-encode.ts")).toEqual([]);
    expect(v(code, "src/server/trade/chain-rpc.ts").length).toBeGreaterThan(0);
    expect(v(code, "src/server/trade/quote.ts").length).toBeGreaterThan(0);
    // swap.ts still may not name any signing or sending function
    expect(v(`await sendTransaction(x)`, "src/server/trade/swap.ts").length).toBeGreaterThan(0);
    expect(
      v(`const p = REGISTRY.permit2.address;`, "src/server/trade/swap-encode.ts").length,
    ).toBeGreaterThan(0);
    expect(v(`await sendTransaction(x)`, "src/server/trade/swap-encode.ts").length).toBeGreaterThan(
      0,
    );
  });
  it.each([
    ["the Universal Router", `const r = REGISTRY.universalRouter.address;`],
    ["Permit2", `const p = REGISTRY.permit2.address;`],
    ["typed-data signing", `await signTypedData(x)`],
    ["message signing", `await signMessage(x)`],
    ["sending a transaction", `await sendTransaction(x)`],
    ["writing a contract", `await writeContract(x)`],
    ["simulating a contract write", `await simulateContract(x)`],
    ["a send-transaction method string", `const m = "eth_sendTransaction"`],
  ])("flags %s", (_n, code) => {
    expect(v(code).length).toBeGreaterThan(0);
  });
  it("lets only swap.ts read Permit2, and only as REGISTRY.permit2 (the sell preview's allowance read)", () => {
    const swap = "src/server/trade/swap.ts";
    const read = `const p = REGISTRY.permit2.address;`;
    expect(v(read, swap)).toEqual([]);
    expect(v(read, "src/server/trade/quote.ts").length).toBe(1);
    expect(v(read, "src/server/trade/swap-encode.ts").length).toBe(1);
    // no alias, no string and no other path to it, even in swap.ts
    expect(v(`const permit2 = 1;`, swap).length).toBe(1);
    expect(v(`const p = REGISTRY["permit2"];`, swap).length).toBe(1);
    expect(v(`const p = other.permit2;`, swap).length).toBe(1);
    expect(v(`const { permit2 } = REGISTRY;`, swap).length).toBe(1);
    // and nothing that signs or sends with it
    expect(v(`await signTypedData(REGISTRY.permit2)`, swap).length).toBe(1);
  });
  it("lets the registry itself define the pinned later entries", () => {
    expect(
      v(
        `export const REGISTRY = { universalRouter: {}, permit2: {} }`,
        "src/server/trade/registry.ts",
      ),
    ).toEqual([]);
  });
  it("ignores comments", () => {
    expect(v(`// never use universalRouter or permit2 here\nconst a = 1;`)).toEqual([]);
  });
});

describe("viemImportViolations", () => {
  const IN = "src/server/trade/abi.ts";
  const v = (code: string, file = IN) => viemImportViolations(code, file);
  it("accepts approved named imports in the trade code", () => {
    expect(
      v(
        `import { encodeFunctionData, decodeFunctionResult, keccak256, parseAbi, encodeAbiParameters } from "viem";\nimport type { Abi, Hex } from "viem";`,
      ),
    ).toEqual([]);
    expect(v(`import { z } from "zod"`)).toEqual([]);
  });
  it.each([
    ["a client", `import { createPublicClient } from "viem"`],
    ["a wallet client", `import { createWalletClient } from "viem"`],
    ["a transport", `import { http, custom } from "viem"`],
    ["signing", `import { signTypedData } from "viem"`],
    ["an account", `import { privateKeyToAccount } from "viem/accounts"`],
    ["chains", `import { base } from "viem/chains"`],
    ["a subpath", `import { keccak256 } from "viem/utils"`],
    ["a namespace import", `import * as viem from "viem"`],
    ["a default import", `import viem from "viem"`],
    ["a side-effect import", `import "viem"`],
    ["a re-export", `export { keccak256 } from "viem"`],
    ["export *", `export * from "viem"`],
    ["a dynamic import", `const m = await import("viem")`],
    ["a require", `const m = require("viem")`],
    ["an aliased forbidden name", `import { createPublicClient as keccak256 } from "viem"`],
    ["an unreviewed type name", `import type { WalletClient } from "viem"`],
  ])("flags %s", (_n, code) => {
    expect(v(code).length).toBeGreaterThan(0);
  });
  it("flags viem anywhere outside src/server/trade/", () => {
    for (const file of [
      "src/lib/x.ts",
      "src/components/Y.tsx",
      "src/app/page.tsx",
      "src/lib/wallet/rpc.ts",
      "src/server/providers/z.ts",
    ])
      expect(v(`import { keccak256 } from "viem"`, file), file).toHaveLength(1);
  });
  it("flags `import x = require()` of viem", () => {
    expect(v(`import v = require("viem");`)).toHaveLength(1);
    expect(v(`import v = require("viem/accounts");`).length).toBeGreaterThan(0);
  });
  it("ignores mentions in comments and strings", () => {
    expect(v(`// import { createWalletClient } from "viem"\nconst s = "viem/accounts"`)).toEqual(
      [],
    );
  });
});

describe("packageRoot", () => {
  it.each([
    ["viem", "viem"],
    ["viem/accounts", "viem"],
    ["next/navigation", "next"],
    ["@noble/curves/secp256k1", "@noble/curves"],
    ["@scure/bip32", "@scure/bip32"],
  ])("%s -> %s", (spec, root) => expect(packageRoot(spec)).toBe(root));
});

describe("importSpecifiers", () => {
  it("sees every import form, including import-equals", () => {
    const code = `import a from "a"; export { b } from "b"; import("c"); require("d"); import e = require("e"); import(\`f\`);`;
    expect(importSpecifiers(parse(code, "x.ts")).sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
  });
});

describe("undeclaredImportViolations", () => {
  const DECLARED = ["next", "react", "zod", "viem"];
  const v = (code: string, file = "src/server/trade/x.ts") =>
    undeclaredImportViolations(code, file, DECLARED);

  it("accepts declared packages, subpaths, aliases, relative paths, built-ins and server-only", () => {
    expect(
      v(`import { NextResponse } from "next/server";
         import React from "react";
         import { z } from "zod";
         import { keccak256 } from "viem";
         import { a } from "@/lib/a";
         import { b } from "./b";
         import { c } from "../c";
         import { createHash } from "node:crypto";
         import net from "node:net";
         import fs from "fs";
         import "server-only";`),
    ).toEqual([]);
  });

  it.each([
    ["a hoisted transitive package that can sign", `import { Secp256k1 } from "ox";`],
    ["noble curves", `import { secp256k1 } from "@noble/curves/secp256k1";`],
    ["noble hashes", `import { keccak_256 } from "@noble/hashes/sha3";`],
    ["scure bip32 (HD keys)", `import { HDKey } from "@scure/bip32";`],
    ["scure bip39 (seed phrases)", `import { mnemonicToSeed } from "@scure/bip39";`],
    ["ethers v5 pieces", `import { Wallet } from "@ethersproject/wallet";`],
    ["ethers", `import { Wallet } from "ethers";`],
    ["ethereum-cryptography", `import { sign } from "ethereum-cryptography/secp256k1";`],
    ["elliptic", `import { ec } from "elliptic";`],
    ["web3", `import Web3 from "web3";`],
    ["thirdweb", `import { createThirdwebClient } from "thirdweb";`],
    ["an account-abstraction signer", `import { createSmartAccountClient } from "permissionless";`],
    ["abitype (declared by nobody)", `import { parseAbi } from "abitype";`],
    ["ws", `import WebSocket from "ws";`],
    ["a package nobody declared", `import x from "left-pad";`],
    ["a scoped undeclared package", `import x from "@scope/thing/deep";`],
    ["export-from", `export { secp256k1 } from "@noble/curves/secp256k1";`],
    ["export *", `export * from "ox";`],
    ["a side-effect import", `import "ox";`],
    ["a dynamic import", `const m = await import("@noble/curves");`],
    ["a require", `const m = require("ox");`],
    ["import-equals require", `import o = require("ox");`],
    ["a type-only import (still a dependency edge)", `import type { Foo } from "ox";`],
  ])("flags %s", (_n, code) => {
    expect(v(code)).toHaveLength(1);
  });

  it("flags a non-literal dynamic import or require, which cannot be checked", () => {
    expect(v(`const m = await import(name);`)).toHaveLength(1);
    expect(v(`const m = require(["o", "x"].join(""));`)).toHaveLength(1);
    expect(v("const m = await import(`ox`);")).toHaveLength(1);
  });

  it("flags a banned package even when somebody declares it", () => {
    const flagged = undeclaredImportViolations(`import x from "ox";`, "src/a.ts", ["ox"]);
    expect(flagged).toEqual(['import of banned package "ox"']);
    expect(
      undeclaredImportViolations(`import x from "@noble/curves";`, "src/a.ts", ["@noble/curves"]),
    ).toHaveLength(1);
  });

  it("is not fooled by lookalike names or mentions in comments and strings", () => {
    expect(v(`import x from "viem-extra";`)).toHaveLength(1);
    expect(v(`import x from "reactive";`)).toHaveLength(1);
    expect(v(`// import x from "ox"\nconst s = 'from "ox"'`)).toEqual([]);
  });
});

describe("bannedWalletPackage: signing and key-handling stacks", () => {
  it.each([
    "ox",
    "@noble/curves",
    "@noble/hashes",
    "@noble/secp256k1",
    "@noble/post-quantum",
    "@scure/bip32",
    "@scure/bip39",
    "@ethersproject/signing-key",
    "@ethereumjs/tx",
    "ethereumjs-wallet",
    "ethereum-cryptography",
    "elliptic",
    "secp256k1",
    "thirdweb",
    "@thirdweb-dev/sdk",
    "web3-eth",
    "@web3-react/core",
    "@wallet-standard/base",
    "@privy-io/react-auth",
    "@dynamic-labs/sdk-react-core",
    "@particle-network/auth",
    "@zerodev/sdk",
    "@account-abstraction/sdk",
    "permissionless",
  ])("bans %s", (name) => expect(bannedWalletPackage(name)).toBe(true));

  it.each(["viem", "next", "react", "react-dom", "zod", "abitype", "oxlint", "boxen", "noble"])(
    "does not ban %s",
    (name) => expect(bannedWalletPackage(name)).toBe(false),
  );
});

describe("simulateTransactionViolations (only swap.ts may run a simulated transaction)", () => {
  const SWAP = "src/server/trade/swap.ts";
  const v = (code: string, file: string) => simulateTransactionViolations(code, file);
  it("accepts the one call in swap.ts and the three definitions", () => {
    expect(v("async function f(snap) { return snap.simulateTransaction({}); }", SWAP)).toEqual([]);
    expect(
      v("interface S { simulateTransaction(tx: T): Promise<O>; }", "src/server/trade/reader.ts"),
    ).toEqual([]);
    expect(
      v(
        "const s = { async simulateTransaction(tx) { return 1; } };",
        "src/server/trade/chain-rpc.ts",
      ),
    ).toEqual([]);
    expect(
      v(
        "const s = { async simulateTransaction(tx) { return 1; } };",
        "src/server/trade/__testing__/chain.ts",
      ),
    ).toEqual([]);
  });
  it.each([
    [
      "a call from another trade module",
      "snap.simulateTransaction({})",
      "src/server/trade/quote.ts",
    ],
    ["a call from the route", "await snap.simulateTransaction({})", "src/app/api/x/route.ts"],
    [
      "a call from the RPC module itself",
      "snap.simulateTransaction({})",
      "src/server/trade/chain-rpc.ts",
    ],
    ["an element access", 'snap["simulateTransaction"]({})', SWAP],
    ["an alias", "const f = snap.simulateTransaction; f({});", SWAP],
    ["a destructuring", "const { simulateTransaction } = snap;", SWAP],
    ["a bound method", "const f = snap.simulateTransaction.bind(snap);", SWAP],
    ["a string key elsewhere", 'const k = "simulateTransaction";', "src/server/trade/resolve.ts"],
    ["Reflect near the snapshot (L-A)", "Reflect.get(snap, 'simulate' + 'Transaction')", SWAP],
    [
      "a computed key on the snapshot (L-A)",
      "const k = ['simulate','Transaction'].join(''); snap[k]({});",
      SWAP,
    ],
    ["a spread of the snapshot (L-A)", "const copy = { ...snap };", SWAP],
    [
      "a definition in another file",
      "const s = { simulateTransaction() {} };",
      "src/server/trade/quote.ts",
    ],
    ["a call inside a definition file", "x.simulateTransaction(1)", "src/server/trade/reader.ts"],
  ])("flags %s", (_n, code, file) => {
    expect(v(code, file).length).toBeGreaterThan(0);
  });
});

describe("sealSimulationViolations (only swap.ts may mint a VerifiedSimulation)", () => {
  const SWAP = "src/server/trade/swap.ts";
  const PINNED = `import { sealSimulation } from "./swap-encode";
function createSwapEngine() {
  async function simulateQuoted(snap, quote, poolKey, request) {
    const { sender } = request;
    const finalSim = sealSimulation(sender, built, plan);
    const controlSim = sealSimulation(sender, control, controlPlan);
  }
}`;
  /** `body` placed inside a correctly nested `simulateQuoted`, so only `body` can be at fault. */
  const inQuoted = (body: string, head = "const { sender } = request;") =>
    `import { sealSimulation } from "./swap-encode";\nexport function createSwapEngine(deps) {\n  async function simulateQuoted(s, q, k, request) {\n    ${head}\n    ${body}\n  }\n  async function simulate(request) {\n    return simulateQuoted(s, q, k, request);\n  }\n  return { simulate };\n}`;
  const ENC = "src/server/trade/swap-encode.ts";
  const v = (code: string, file: string) => sealSimulationViolations(code, file);

  it("allows the declaration in swap-encode.ts and the import and plain calls in swap.ts", () => {
    expect(v("export function sealSimulation(a, b, c) { return null; }", ENC)).toEqual([]);
    expect(v(PINNED, SWAP)).toEqual([]);
  });

  it.each([
    ["a call from the route", "sealSimulation(a, b, c)", "src/app/api/x/route.ts"],
    [
      "an import in another server file",
      'import { sealSimulation } from "./swap-encode";',
      "src/server/trade/quote.ts",
    ],
    ["a call from chain-rpc.ts", "sealSimulation(a, b, c)", "src/server/trade/chain-rpc.ts"],
    ["an alias in swap.ts", "const f = sealSimulation; f(a, b, c);", SWAP],
    ["a property access in swap.ts", "enc.sealSimulation(a, b, c)", SWAP],
    ["an element access in swap.ts", 'enc["sealSimulation"](a, b, c)', SWAP],
    ["a destructuring in swap.ts", "const { sealSimulation } = enc;", SWAP],
    ["a re-export", 'export { sealSimulation } from "./swap-encode";', "src/server/trade/x.ts"],
    ["an internal call in the definition file", "sealSimulation(a, b, c)", ENC],
    ["a namespace import", 'import * as enc from "./swap-encode";', SWAP],
    [
      "a namespace import by alias path",
      'import * as enc from "@/server/trade/swap-encode";',
      "src/a.ts",
    ],
    ["export *", 'export * from "./swap-encode";', "src/server/trade/x.ts"],
    ["a dynamic import", 'const m = await import("./swap-encode");', SWAP],
    ["a require", 'const m = require("./swap-encode");', SWAP],
    ["import = require", 'import enc = require("./swap-encode");', SWAP],
  ])("flags %s", (_n, code, file) => {
    expect(v(code, file).length).toBeGreaterThan(0);
  });

  it.each([
    [
      "a call outside simulateQuoted",
      'import { sealSimulation } from "./swap-encode"; const s = sealSimulation(sender, b, c);',
    ],
    [
      "an exported wrapper",
      'import { sealSimulation } from "./swap-encode"; export const mint = (a, b, c) => sealSimulation(a, b, c);',
    ],
    [
      "a wrapper function declaration",
      'import { sealSimulation } from "./swap-encode"; export function mint(sender, b, c) { const s = sealSimulation(sender, b, c); return s; }',
    ],
    [
      "a return of the call inside simulateQuoted",
      inQuoted("return sealSimulation(sender, b, c);"),
    ],
    ["a call passed on as an argument", inQuoted("use(sealSimulation(sender, b, c));")],
    ["a let instead of a const", inQuoted("let s = sealSimulation(sender, b, c);")],
    ["another first argument", inQuoted("const s = sealSimulation(request.sender, b, c);")],
    ["a literal sender", inQuoted('const s = sealSimulation("0x00", b, c);')],
    [
      "a nested arrow inside simulateQuoted",
      inQuoted("const f = () => { const s = sealSimulation(sender, b, c); };"),
    ],
    [
      "a nested function expression",
      inQuoted("const f = function () { const s = sealSimulation(sender, b, c); };"),
    ],
    ["an extra argument", inQuoted("const s = sealSimulation(sender, b, c, d);")],
    ["a call via .call", inQuoted("const s = sealSimulation.call(null, sender, b, c);")],
  ])("flags, in swap.ts, %s", (_n, code) => {
    expect(v(code, SWAP).length).toBeGreaterThan(0);
  });

  it("control: the helper's correctly nested call passes", () => {
    expect(v(inQuoted("const s = sealSimulation(sender, b, c);"), SWAP)).toEqual([]);
  });

  // Phase 4.4.1: simulateQuoted itself must not escape createSwapEngine.
  describe("simulateQuoted cannot escape the engine", () => {
    const engine = (tail: string, simulateBody = "return simulateQuoted(s, q, k, request);") =>
      `import { sealSimulation } from "./swap-encode";\nexport function createSwapEngine(deps) {\n  async function simulateQuoted(s, q, k, request) {\n    const { sender } = request;\n    const x = sealSimulation(sender, b, c);\n  }\n  async function simulate(request) {\n    ${simulateBody}\n  }\n  ${tail}\n}`;

    it("control: the approved shape passes", () => {
      expect(v(engine("return { simulate };"), SWAP)).toEqual([]);
    });

    it.each([
      ["returned in an object (shorthand)", engine("return { simulate, simulateQuoted };")],
      ["returned in an object (renamed)", engine("return { simulate: simulateQuoted };")],
      ["returned directly", engine("return simulateQuoted;")],
      ["returned in an array", engine("return [simulate, simulateQuoted];")],
      ["aliased", engine("const f = simulateQuoted; return { simulate, f };")],
      ["passed as an argument", engine("register(simulateQuoted); return { simulate };")],
      ["bound", engine("const f = simulateQuoted.bind(null); return { simulate };")],
      ["stored on a global", engine("globalThis.q = simulateQuoted; return { simulate };")],
      ["a string key", engine('return { simulate, ["simulateQuoted"]: 1 };')],
      [
        "called outside simulate",
        engine("const p = simulateQuoted(1, 2, 3, 4); return { simulate };"),
      ],
      [
        "aliased inside simulate",
        engine("return { simulate };", "const f = simulateQuoted; return f(s, q, k, request);"),
      ],
      [
        "called via .call inside simulate",
        engine("return { simulate };", "return simulateQuoted.call(null, s, q, k, request);"),
      ],
      [
        "called but not returned inside simulate",
        engine("return { simulate };", "const r = simulateQuoted(s, q, k, request); return r;"),
      ],
      [
        "called in a nested arrow inside simulate",
        engine("return { simulate };", "return (() => simulateQuoted(s, q, k, request))();"),
      ],
      [
        "a shadowing parameter in simulate",
        `import { sealSimulation } from "./swap-encode";\nexport function createSwapEngine() {\n  async function simulateQuoted(s, q, k, request) { const { sender } = request; const x = sealSimulation(sender, b, c); }\n  async function simulate(simulateQuoted) { return simulateQuoted(1); }\n  return { simulate };\n}`,
      ],
      ["a second declaration", engine("function simulateQuoted() {} return { simulate };")],
      [
        "a returned call from another engine function",
        engine(
          "async function mint(r) { return simulateQuoted(s, q, k, r); } return { simulate, mint };",
        ),
      ],
      [
        "a returned call from a nested simulate",
        engine(
          "function inner() { async function simulate(r) { return simulateQuoted(s, q, k, r); } } return { simulate };",
        ),
      ],
      [
        "a call as an expression statement in simulate",
        engine("return { simulate };", "simulateQuoted(s, q, k, request); return null;"),
      ],
      [
        "passed as an argument in the returned call in simulate",
        engine("return { simulate };", "return wrap(simulateQuoted);"),
      ],
      [
        "an exported simulate holding the call",
        engine("return { simulate };").replace(
          "async function simulate(",
          "export async function simulate(",
        ),
      ],
      [
        "the call in a simulate of another module-level function",
        engine("return { simulate };") +
          "\nexport function createOther() { async function simulate(r) { return simulateQuoted(1, 2, 3, r); } return { simulate }; }",
      ],
      [
        "a property of it returned from simulate",
        engine("return { simulate };", "return simulateQuoted.bind;"),
      ],
      [
        "the call in a simulate of a nested createSwapEngine",
        engine("return { simulate };") +
          "\nfunction outer() { function createSwapEngine() { async function simulate(r) { return simulateQuoted(1, 2, 3, r); } } }",
      ],
      [
        "the call in a simulate of a createSwapEngine namespace",
        engine("return { simulate };") +
          "\nnamespace createSwapEngine { async function simulate(r) { return simulateQuoted(1, 2, 3, r); } }",
      ],
      [
        "a returned call in a block of simulate",
        engine("return { simulate };", "{ return simulateQuoted(s, q, k, request); }"),
      ],
      ["an export clause", engine("return { simulate };") + "\nexport { simulateQuoted };"],
    ])("flags %s", (_n, code) => {
      expect(v(code, SWAP).length).toBeGreaterThan(0);
    });

    it("does not apply the rule to other files", () => {
      expect(
        v("const simulateQuoted = 1; export { simulateQuoted };", "src/server/trade/x.ts"),
      ).toEqual([]);
    });
  });

  // L-2: every bypass the third review found, plus the neighbouring shapes.
  it.each([
    [
      "a top-level exported simulateQuoted wrapper",
      'import { sealSimulation } from "./swap-encode";\nexport function simulateQuoted(sender, b, c) { const s = sealSimulation(sender, b, c); return s; }',
    ],
    [
      "a top-level simulateQuoted that is not exported",
      'import { sealSimulation } from "./swap-encode";\nfunction simulateQuoted(request) { const { sender } = request; const s = sealSimulation(sender, b, c); }',
    ],
    [
      "an exported simulateQuoted nested in createSwapEngine",
      'import { sealSimulation } from "./swap-encode";\nexport function createSwapEngine() { export function simulateQuoted(request) { const { sender } = request; const s = sealSimulation(sender, b, c); } }',
    ],
    [
      "simulateQuoted nested one level deeper than createSwapEngine",
      'import { sealSimulation } from "./swap-encode";\nexport function createSwapEngine() { function inner() { function simulateQuoted(request) { const { sender } = request; const s = sealSimulation(sender, b, c); } } }',
    ],
    [
      "simulateQuoted inside a block of createSwapEngine",
      'import { sealSimulation } from "./swap-encode";\nexport function createSwapEngine() { { function simulateQuoted(request) { const { sender } = request; const s = sealSimulation(sender, b, c); } } }',
    ],
    [
      "simulateQuoted nested in a top-level function with another name",
      'import { sealSimulation } from "./swap-encode";\nexport function mintAnything() { async function simulateQuoted(request) { const { sender } = request; const s = sealSimulation(sender, b, c); return s; } return simulateQuoted; }',
    ],
    [
      "createSwapEngine not at module level",
      'import { sealSimulation } from "./swap-encode";\nfunction outer() { function createSwapEngine() { function simulateQuoted(request) { const { sender } = request; const s = sealSimulation(sender, b, c); } } }',
    ],
    [
      "a getter accessor on the path",
      inQuoted("const o = { get x() { const s = sealSimulation(sender, b, c); return s; } };"),
    ],
    [
      "a setter accessor on the path",
      inQuoted("const o = { set x(v) { const s = sealSimulation(sender, b, c); } };"),
    ],
    [
      "a class constructor on the path",
      inQuoted("class K { constructor() { const s = sealSimulation(sender, b, c); } }"),
    ],
    [
      "a class static block on the path",
      inQuoted("class K { static { const s = sealSimulation(sender, b, c); } }"),
    ],
    [
      "a class method on the path",
      inQuoted("class K { m() { const s = sealSimulation(sender, b, c); } }"),
    ],
    ["a nested block", inQuoted("{ const s = sealSimulation(sender, b, c); }")],
    ["an if branch", inQuoted("if (ok) { const s = sealSimulation(sender, b, c); }")],
    ["a try block", inQuoted("try { const s = sealSimulation(sender, b, c); } catch {}")],
    ["a loop body", inQuoted("for (const x of xs) { const s = sealSimulation(sender, b, c); }")],
    [
      "a block-shadowed sender",
      inQuoted("{ const sender = '0xattacker'; } const s = sealSimulation(sender, b, c);"),
    ],
    [
      "a shadowed sender in a nested block before the call",
      inQuoted("if (x) { let sender = 1; } const s = sealSimulation(sender, b, c);"),
    ],
    [
      "a sender parameter on simulateQuoted",
      'import { sealSimulation } from "./swap-encode";\nexport function createSwapEngine() { async function simulateQuoted(sender) { const s = sealSimulation(sender, b, c); } }',
    ],
    [
      "sender declared as a plain const",
      inQuoted("const s = sealSimulation(sender, b, c);", "const sender = '0xattacker';"),
    ],
    [
      "sender destructured from something other than request",
      inQuoted("const s = sealSimulation(sender, b, c);", "const { sender } = attacker;"),
    ],
    [
      "sender renamed from another property",
      inQuoted("const s = sealSimulation(sender, b, c);", "const { from: sender } = request;"),
    ],
    [
      "sender with a default value",
      inQuoted(
        "const s = sealSimulation(sender, b, c);",
        "const { sender = '0xattacker' } = request;",
      ),
    ],
    [
      "sender declared with let",
      inQuoted("const s = sealSimulation(sender, b, c);", "let { sender } = request;"),
    ],
    [
      "a sender declared twice",
      inQuoted("function f(sender) {} const s = sealSimulation(sender, b, c);"),
    ],
    ["a destructured result", inQuoted("const [s] = [sealSimulation(sender, b, c)];")],
    ["an exported const result", inQuoted("export const s = sealSimulation(sender, b, c);")],
  ])("flags, in swap.ts, %s", (_n, code) => {
    expect(v(code, SWAP).length).toBeGreaterThan(0);
  });

  it.each([
    "./swap-encode.js",
    "./swap-encode.ts",
    "./swap-encode.mjs",
    "./swap-encode?x=1",
    "./swap-encode#h",
    "./swap-encode/",
    "./swap-encode//",
    "./swap-encode/index",
    "./swap-encode/index.js",
    "@/server/trade/swap-encode.js",
    "../trade/Swap-Encode",
  ])("recognises %s as swap-encode (namespace, export *, dynamic import and require)", (spec) => {
    const other = "src/server/trade/x.ts";
    expect(
      v(`import * as e from "${spec}"; e["seal" + "Simulation"];`, other).length,
    ).toBeGreaterThan(0);
    expect(v(`export * from "${spec}";`, other).length).toBeGreaterThan(0);
    expect(v(`const m = await import("${spec}");`, other).length).toBeGreaterThan(0);
    expect(v(`const m = require("${spec}");`, other).length).toBeGreaterThan(0);
  });

  it.each(["./swap-encoder", "./swap-encode-extra", "./not-swap-encode", "./swap"])(
    "does not treat %s as swap-encode",
    (spec) => {
      expect(v(`import * as e from "${spec}";`, "src/server/trade/x.ts")).toEqual([]);
    },
  );

  it("does not mind other named imports from swap-encode", () => {
    expect(
      v('import { isVerifiedSimulation } from "./swap-encode";', "src/server/trade/chain-rpc.ts"),
    ).toEqual([]);
    expect(v('import type { BuyPlan } from "./swap-encode";', SWAP)).toEqual([]);
  });
});

describe("testingImportViolations (the app never imports a __testing__ fake)", () => {
  const v = (code: string) => testingImportViolations(code, "src/server/trade/x.ts");
  it.each([
    ["an import", 'import { sealedBuy } from "./__testing__/swap-world";'],
    ["a parent-relative import", 'import { harness } from "../trade/__testing__/chain";'],
    ["a type import", 'import type { World } from "./__testing__/chain";'],
    ["a side-effect import", 'import "./__testing__/chain";'],
    ["export from", 'export { sealedBuy } from "./__testing__/swap-world";'],
    ["export *", 'export * from "./__testing__/swap-world";'],
    ["a dynamic import", 'const m = await import("./__testing__/chain");'],
    ["a require", 'const m = require("./__testing__/chain");'],
    ["the folder itself", 'import x from "./__testing__";'],
  ])("flags %s", (_n, code) => {
    expect(v(code).length).toBeGreaterThan(0);
  });
  it("does not mind other imports", () => {
    expect(v('import { a } from "./quote"; import b from "./not__testing__x";')).toEqual([]);
  });
});
