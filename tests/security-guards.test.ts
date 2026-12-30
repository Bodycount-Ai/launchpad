/**
 * Static guard tests over the real source tree. Tripwires for common mistakes, NOT proof of
 * security. The detectors are themselves tested in guards.test.ts. See docs/SECURITY.md.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { WALLET_METHODS } from "../src/lib/wallet/rpc";
import {
  ROOT,
  findServerLeak,
  forbiddenPatternHits,
  importSpecifiers,
  callsPageLoader,
  dataComponentViolations,
  isClientModule,
  isPageFile,
  isRouteFile,
  loaderViolations,
  pageViolations,
  taxNoteViolations,
  bannedWalletPackage,
  walletBoundaryViolations,
  walletRpcModuleViolations,
  serverRpcModuleViolations,
  viemImportViolations,
  undeclaredImportViolations,
  simulateTransactionViolations,
  TRADE_ROUTER_FILES,
  CLIENT_ROUTER_FILE,
  WALLET_RPC_FILE,
  WALLET_SEND_METHOD,
  sealSimulationViolations,
  testingImportViolations,
  tradeAbiViolations,
  tradeExecutionViolations,
  TRADE_ABI_FILE,
  SERVER_RPC_FILE,
  SERVER_RPC_METHODS,
  mayReadProcessEnv,
  nextConfigLeaks,
  parse,
  read,
  rel,
  routeViolations,
  sourceFiles,
  usesServerActions,
  walk,
  SRC,
  BODYCOUNT_FETCH_FILES,
} from "./guards";

/** The one browser-side fetch: a same-origin GET of our own quote route (checked below). */
const QUOTE_PREVIEW_FILE = "src/components/token/quote-preview.tsx";
/** Phase 4.5b PR A: the buy panel's two same-origin GETs (prepare-buy and tx status). */
const BUY_PANEL_FILE = "src/components/token/buy-panel.tsx";
const SELL_PANEL_FILE = "src/components/token/sell-panel.tsx";
const SELL_PREVIEW_FILE = "src/components/token/sell-preview.tsx";
const source = sourceFiles();
const importSpecs = (code: string) => importSpecifiers(parse(code, "x.tsx"));

describe("security guards (real source tree)", () => {
  it("finds source files to scan", () => {
    expect(source.length).toBeGreaterThan(5);
  });

  it("contains no forbidden sinks, secrets handling or browser storage", () => {
    const hits = source.flatMap((f) => forbiddenPatternHits(read(f)).map((h) => `${rel(f)}: ${h}`));
    expect(hits).toEqual([]);
  });

  it("reads process.env only in server code", () => {
    const bad = source.filter((f) => read(f).includes("process.env") && !mayReadProcessEnv(f));
    expect(bad.map(rel)).toEqual([]);
  });

  it("has no server actions (they would be POST endpoints without a CSRF review)", () => {
    const bad = source.filter((f) => usesServerActions(parse(read(f), f)));
    expect(bad.map(rel)).toEqual([]);
  });

  it("client components never reach server-only code, directly or transitively", () => {
    const leaks = source
      .filter((f) => isClientModule(parse(read(f), f)))
      .map((f) => ({ f, chain: findServerLeak(f) }))
      .filter((x) => x.chain)
      .map((x) => x.chain!.map((c) => (c.startsWith("/") ? rel(c) : c)).join(" -> "));
    expect(leaks).toEqual([]);
  });

  it("every route handler (any extension) is GET-only and wrapped in protectedGet", () => {
    const routes = walk(SRC).filter(isRouteFile);
    expect(routes.length).toBeGreaterThan(0);
    const problems = routes.flatMap((f) =>
      routeViolations(read(f), f).map((p) => `${rel(f)}: ${p}`),
    );
    expect(problems).toEqual([]);
  });

  it("every page that reads data guards once and uses loaders, never the provider", () => {
    const pages = walk(SRC).filter(isPageFile);
    expect(pages.length).toBeGreaterThan(1);
    const problems = pages.flatMap((f) => pageViolations(read(f), f).map((p) => `${rel(f)}: ${p}`));
    expect(problems).toEqual([]);
  });

  it("data-loading components outside page.tsx are guarded too, and a page rendering one guards", () => {
    const ui = source.filter(
      (f) =>
        /\.tsx?$/.test(f) &&
        !/\.test\./.test(f) &&
        !isPageFile(f) &&
        !isRouteFile(f) &&
        /[\\/]src[\\/](app|components|lib)[\\/]/.test(f),
    );
    const problems = ui.flatMap((f) =>
      dataComponentViolations(read(f), f).map((p) => `${rel(f)}: ${p}`),
    );
    expect(problems).toEqual([]);

    // Not vacuous: the Discover results component is recognised as data-loading...
    const dataFiles = ui
      .filter((f) => callsPageLoader(read(f), f))
      .map((f) => rel(f).split("\\").join("/"));
    expect(dataFiles).toContain("src/app/discover-results.tsx");
    // ...and every page that imports such a component must itself guard once, before it.
    const pages = walk(SRC).filter(isPageFile);
    for (const page of pages) {
      const code = read(page);
      const uses = dataFiles.some((d) => {
        const base = d.replace(/\.tsx?$/, "");
        return importSpecs(code).some(
          (spec) =>
            spec.startsWith(".") &&
            join(dirname(page), spec)
              .split("\\")
              .join("/")
              .endsWith(base.replace(/^src\//, "src/")),
        );
      });
      const p = pageViolations(code, page, { rendersDataComponent: uses });
      expect(p, rel(page)).toEqual([]);
    }
  });

  it("page loaders require PageAccess as their first parameter", () => {
    const loaders = walk(join(SRC, "server/pages")).filter(
      (f) => /\.ts$/.test(f) && !/\.test\./.test(f),
    );
    expect(loaders.length).toBeGreaterThan(0);
    const problems = loaders.flatMap((f) =>
      loaderViolations(read(f), f).map((p) => `${rel(f)}: ${p}`),
    );
    expect(problems).toEqual([]);
  });

  it("UI that shows tax carries the tax explanation (tax is never the total cost)", () => {
    const ui = source.filter((f) => /\.tsx$/.test(f));
    const problems = ui.flatMap((f) => taxNoteViolations(read(f), f).map((p) => `${rel(f)}: ${p}`));
    expect(problems).toEqual([]);
  });

  it("wallet code is connect-and-read only: no other wallet RPC method, no provider call outside the RPC module", () => {
    const problems = source.flatMap((f) =>
      walletBoundaryViolations(read(f), rel(f).split("\\").join("/"), WALLET_METHODS).map(
        (p) => `${rel(f)}: ${p}`,
      ),
    );
    expect(problems).toEqual([]);
    // Not vacuous: the RPC module does name the allowlisted methods.
    expect(read(join(SRC, "lib/wallet/rpc.ts"))).toContain("wallet_switchEthereumChain");
  });

  it("the wallet RPC module has no generic export, only literal methods, and eth_call only from the two fixed token reads", () => {
    expect(walletRpcModuleViolations(read(join(SRC, "lib/wallet/rpc.ts")))).toEqual([]);
  });

  it("the wallet RPC module's header does not claim the repository makes signing impossible", () => {
    const header = read(join(SRC, "lib/wallet/rpc.ts")).slice(0, 2500);
    expect(header).not.toMatch(/cannot be expressed in this app/i);
    expect(header).not.toMatch(
      /impossible|cannot be bypassed|guarantee(s|d)? (that )?(no|signing)/i,
    );
    // It must say what the claim is limited to, and that the guard is a bypassable tripwire.
    expect(header).toMatch(/property of THIS module, not a guarantee about the repository/);
    expect(header).toMatch(/tripwire that a\s+\*? ?determined contributor can bypass/);
  });

  it("no wallet library or signing stack is a dependency or an import", () => {
    const pkg = JSON.parse(read(join(ROOT, "package.json"))) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    expect(names.filter(bannedWalletPackage)).toEqual([]);
    const imported = source.flatMap((f) =>
      importSpecifiers(parse(read(f), f))
        .filter((s) => !s.startsWith(".") && !s.startsWith("@/"))
        .filter(bannedWalletPackage)
        .map((s) => `${rel(f)}: ${s}`),
    );
    expect(imported).toEqual([]);
  });

  it("the server chain reader names only read methods and exports no generic request function", () => {
    const code = read(join(ROOT, SERVER_RPC_FILE));
    expect(serverRpcModuleViolations(code)).toEqual([]);
    // Not vacuous: it does name every approved method.
    for (const m of SERVER_RPC_METHODS) expect(code).toContain(`"${m}"`);
  });

  it("viem is imported only under src/server/trade/, by approved names only (encoding and hashing, no clients, accounts or signers)", () => {
    const problems = source.flatMap((f) =>
      viemImportViolations(read(f), rel(f).split("\\").join("/")).map((p) => `${rel(f)}: ${p}`),
    );
    expect(problems).toEqual([]);
    // Not vacuous: the trade code does import it.
    expect(source.some((f) => /from "viem"/.test(read(f)))).toBe(true);
  });

  it("application source imports only packages declared in dependencies (no hoisted transitive package, e.g. ox or @noble/curves) and no banned signing stack", () => {
    const pkg = JSON.parse(read(join(ROOT, "package.json"))) as {
      dependencies?: Record<string, string>;
    };
    const declared = Object.keys(pkg.dependencies ?? {});
    expect(declared).toContain("viem");
    const problems = source.flatMap((f) =>
      undeclaredImportViolations(read(f), rel(f).split("\\").join("/"), declared).map(
        (p) => `${rel(f)}: ${p}`,
      ),
    );
    expect(problems).toEqual([]);
  });

  it("no application source imports a test fake from a __testing__ folder", () => {
    const problems = source.flatMap((f) =>
      testingImportViolations(read(f), rel(f).split("\\").join("/")).map((p) => `${rel(f)}: ${p}`),
    );
    expect(problems).toEqual([]);
    // Not vacuous: the fakes exist and the guards treat them as test code.
    expect(existsSync(join(SRC, "server/trade/__testing__/chain.ts"))).toBe(true);
    expect(source.map(rel).some((f) => f.includes("__testing__"))).toBe(false);
  });

  it("only swap.ts mints a VerifiedSimulation (sealSimulation has one declaration and one caller)", () => {
    const files = source.filter((f) => !/\.test\.tsx?$/.test(f));
    const problems = files.flatMap((f) =>
      sealSimulationViolations(read(f), rel(f).split("\\").join("/")).map((p) => `${rel(f)}: ${p}`),
    );
    expect(problems).toEqual([]);
    // Not vacuous: exactly the declaration, the one caller and a comment in reader.ts name it.
    const real = files
      .filter((f) => read(f).includes("sealSimulation"))
      .map((f) => rel(f).split("\\").join("/"))
      .sort();
    expect(real).toEqual([
      "src/server/trade/reader.ts", // a comment only
      "src/server/trade/swap-encode.ts",
      "src/server/trade/swap.ts",
    ]);
  });

  it("the trade ABIs contain only reads (plus Multicall3 aggregate3 and the Quoter, both eth_call-only)", () => {
    const code = read(join(ROOT, TRADE_ABI_FILE));
    expect(tradeAbiViolations(code)).toEqual([]);
    // Not vacuous: it does contain the two exceptions and many views.
    expect(code).toContain("function aggregate3");
    expect(code).toContain("function quoteExactInputSingle");
    expect((code.match(/function \w+\(.*\) view/g) ?? []).length).toBeGreaterThan(10);
  });

  it("trade code references no router, Permit2, signing or transaction function (Phase 4.2 builds none)", () => {
    const tradeFiles = source.filter((f) => {
      const r = rel(f).split("\\").join("/");
      return r.startsWith("src/server/trade/") || r.startsWith("src/lib/trade/");
    });
    expect(tradeFiles.length).toBeGreaterThan(5);
    const problems = tradeFiles.flatMap((f) =>
      tradeExecutionViolations(read(f), rel(f).split("\\").join("/")).map((p) => `${rel(f)}: ${p}`),
    );
    expect(problems).toEqual([]);
  });

  it("only the router files (and the browser's checked copy) name the router; nothing in src signs or approves, and the one send is eth_sendTransaction in the wallet RPC module (Phase 4.5b PR A)", () => {
    const files = source.filter((f) => !/\.test\.tsx?$/.test(f));
    const router = files
      .filter((f) =>
        /REGISTRY\.universalRouter|\buniversalRouter\s*:|0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40/i.test(
          read(f),
        ),
      )
      .map((f) => rel(f).split("\\").join("/"))
      .filter((f) => !TRADE_ROUTER_FILES.includes(f) && f !== CLIENT_ROUTER_FILE);
    expect(router).toEqual([]);
    // Signing, raw transactions and approvals: nowhere at all.
    const signing = files
      .filter((f) =>
        /eth_sendRawTransaction|eth_signTransaction|personal_sign|eth_signTypedData|eth_sign\b|signTypedData|signMessage|approve\s*\(/.test(
          read(f),
        ),
      )
      .map((f) => rel(f).split("\\").join("/"));
    expect(signing).toEqual([]);
    // Sending: only the wallet RPC module, and there exactly twice (the allowlist entry and the one
    // call inside sendVerifiedBuy; walletRpcModuleViolations checks where the call is).
    const sending = files
      .filter((f) => /sendTransaction/.test(read(f)))
      .map((f) => rel(f).split("\\").join("/"));
    expect(sending).toEqual([WALLET_RPC_FILE]);
    const rpc = read(join(ROOT, WALLET_RPC_FILE));
    expect(rpc.match(/sendTransaction/g)).toHaveLength(2);
    expect(rpc.match(new RegExp(`"${WALLET_SEND_METHOD}"`, "g"))).toHaveLength(2);
  });

  it("only swap.ts runs a simulated transaction (the funded eth_call has no other caller)", () => {
    const files = source.filter((f) => !/\.test\.tsx?$/.test(f));
    const problems = files.flatMap((f) =>
      simulateTransactionViolations(read(f), rel(f).split("\\").join("/")).map(
        (p) => `${rel(f)}: ${p}`,
      ),
    );
    expect(problems).toEqual([]);
    // Not vacuous: swap.ts does call it, and the three definitions exist.
    const named = files
      .filter((f) => read(f).includes("simulateTransaction"))
      .map((f) => rel(f).split("\\").join("/"))
      .sort();
    expect(named).toEqual([
      "src/server/trade/chain-rpc.ts",
      "src/server/trade/reader.ts",
      "src/server/trade/swap.ts",
    ]);
    // The test fake is outside the scanned source list; it may only define the method.
    const fake = "src/server/trade/__testing__/chain.ts";
    expect(simulateTransactionViolations(read(join(ROOT, fake)), fake)).toEqual([]);
  });

  it("nothing in the app imports the test-only fake chain", () => {
    const bad = source
      .filter((f) => !/\.test\.tsx?$/.test(f) && !rel(f).includes("__testing__"))
      .filter((f) => read(f).includes("__testing__"))
      .map(rel);
    expect(bad).toEqual([]);
  });

  it("viem is a runtime dependency pinned to exactly 2.58.13", () => {
    const pkg = JSON.parse(read(join(ROOT, "package.json"))) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.viem).toBe("2.58.13");
    expect(pkg.devDependencies?.viem).toBeUndefined();
  });

  it("trade code never reads Clanker API data: it takes a token address and decides from the chain", () => {
    const tradeFiles = source.filter((f) =>
      rel(f).split("\\").join("/").startsWith("src/server/trade/"),
    );
    expect(tradeFiles.length).toBeGreaterThan(0);
    const problems = tradeFiles.flatMap((f) =>
      importSpecifiers(parse(read(f), f))
        .filter((s) => /providers\/(clanker|index|types)|server\/providers$/.test(s))
        .map((s) => `${rel(f)}: ${s}`),
    );
    expect(problems).toEqual([]);
  });

  it("server security modules are marked server-only", () => {
    const required = ["api.ts", "client-ip.ts", "rate-limit.ts"];
    for (const name of required) {
      expect(read(join(SRC, "server/security", name)), name).toMatch(
        /import\s+["']server-only["']/,
      );
    }
  });

  it("makes outbound requests only from the Clanker HTTP client, the trade chain reader, the two previews, the buy and sell panels and the Bodycount launch files", () => {
    const allowed = [
      "src/server/providers/clanker/http.ts",
      SERVER_RPC_FILE,
      QUOTE_PREVIEW_FILE,
      SELL_PREVIEW_FILE,
      BUY_PANEL_FILE,
      SELL_PANEL_FILE,
      ...BODYCOUNT_FETCH_FILES,
    ];
    const bad = source.filter(
      (f) =>
        !allowed.includes(rel(f).split("\\").join("/")) &&
        /(^|[^.\w$])fetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|node:(http|https|http2|tls|dgram)\b/.test(
          read(f),
        ),
    );
    expect(bad.map(rel)).toEqual([]);
  });

  it("the quote preview's one fetch is a same-origin GET of the quote route, nothing else", () => {
    const code = read(join(ROOT, QUOTE_PREVIEW_FILE));
    expect(code.match(/(^|[^.\w$])fetch\s*\(/g)).toHaveLength(1);
    expect(code).toContain("`/api/tokens/${address}/quote?amountIn=");
    expect(code).toMatch(/method:\s*"GET"/);
    expect(code).not.toMatch(
      /\b(POST|PUT|PATCH|DELETE)\b|https?:\/\/|credentials|ethereum|useWallet/,
    );
  });

  it("the buy panel's two fetches are same-origin GETs of the prepare-buy and tx routes, nothing else", () => {
    const code = read(join(ROOT, BUY_PANEL_FILE));
    expect(code.match(/(^|[^.\w$])fetch\s*\(/g)).toHaveLength(2);
    expect(code).toContain("`/api/tokens/${address}/prepare-buy?amountIn=");
    expect(code).toContain("`/api/tx/${hash}?account=");
    expect(code.match(/method:\s*"GET"/g)).toHaveLength(2);
    expect(code).not.toMatch(/\b(POST|PUT|PATCH|DELETE)\b|https?:\/\/|credentials|ethereum/);
  });

  it("the sell panel's two fetches are same-origin GETs of the prepare-sell and tx routes, nothing else", () => {
    const code = read(join(ROOT, SELL_PANEL_FILE));
    expect(code.match(/(^|[^.\w$])fetch\s*\(/g)).toHaveLength(2);
    expect(code).toContain("`/api/tokens/${address}/prepare-sell?amountIn=");
    expect(code).toContain("`/api/tx/${hash}?account=");
    expect(code.match(/method:\s*"GET"/g)).toHaveLength(2);
    expect(code).not.toMatch(/\b(POST|PUT|PATCH|DELETE)\b|https?:\/\/|credentials|ethereum/);
    // It sends only through the controller's sell session: no provider or raw request.
    expect(code).toContain("controller.beginSell(");
    expect(code).not.toMatch(/\.request\s*\(|provider|beginBuy/);
  });

  it("the token page's buy/sell switch fetches nothing and never touches the wallet", () => {
    const code = read(join(ROOT, "src/components/token/trade-tabs.tsx"));
    expect(code).not.toMatch(
      /(^|[^.\w$])fetch\s*\(|useWallet|controller|ethereum|\.request\s*\(|provider/,
    );
    // The stand-in button outside fork mode is disabled and has no handler at all.
    const notLive = code.slice(code.indexOf("export function TradingNotLive"));
    expect(notLive).toMatch(/<button[\s\S]*?\bdisabled\b[\s\S]*?>/);
    expect(notLive).not.toMatch(/onClick|onSubmit|<form/);
  });

  it("the token pages render no buy or sell panels: Bodycount does not trade (owner decision 28 Dec 2026)", () => {
    for (const f of [
      "src/app/token/[address]/page.tsx",
      "src/app/token/[address]/new-token-page.tsx",
    ]) {
      const code = read(join(ROOT, f));
      expect(code, f).not.toMatch(
        /<(BuyPanel|SellPanel|QuotePreview|SellPreview|TradeTabs|TradeBar|TradingNotLive)\b/,
      );
      expect(code, f).not.toMatch(/getBuyMode/);
      expect(code.match(/<TradeSiteButtons\b/g), f).toHaveLength(1);
    }
  });

  it("the sell preview's one fetch is a same-origin GET of the sell-preview route, and it only reads the wallet snapshot", () => {
    const code = read(join(ROOT, SELL_PREVIEW_FILE));
    expect(code.match(/(^|[^.\w$])fetch\s*\(/g)).toHaveLength(1);
    expect(code).toContain("`/api/tokens/${address}/sell-preview?${query}`");
    expect(code).toMatch(/method:\s*"GET"/);
    expect(code).not.toMatch(/\b(POST|PUT|PATCH|DELETE)\b|https?:\/\/|credentials|ethereum/);
    // The connected account is copied into a text field on a press; the wallet is never called.
    expect(code.match(/useWallet\(\)/g)).toHaveLength(1);
    expect(code).toContain("const { snapshot } = useWallet();");
    expect(code).not.toMatch(/\bcontroller\b|\.request\s*\(|provider/);
  });

  it("every server module except the proxy's CSP builder and the type-only types.ts is marked server-only", () => {
    const missing = source
      .filter((f) => rel(f).split("\\").join("/").startsWith("src/server/"))
      .filter((f) => !/server\/security\/csp\.ts$/.test(rel(f)))
      // Type-only module: the UI imports these types, so it must stay importable from client code.
      .filter((f) => !/server\/providers\/types\.ts$/.test(rel(f)))
      .filter((f) => !/import\s+["']server-only["']/.test(read(f)));
    expect(missing.map(rel)).toEqual([]);
  });

  it.each(["BODYCOUNT_E2E_FIXTURES", "BODYCOUNT_E2E_ALLOW_PRODUCTION_BUILD"])(
    "the recorded-fixture switch %s is referenced only by its module, the e2e config and tests/docs",
    (name) => {
      const allowed = new Set(["src/server/providers/fixture-mode.ts"]);
      const bad = source
        .filter((f) => !/\.test\.tsx?$/.test(f))
        .filter((f) => read(f).includes(name))
        .map((f) => rel(f).split("\\").join("/"))
        .filter((f) => !allowed.has(f));
      expect(bad).toEqual([]);
    },
  );

  it.each(["BODYCOUNT_E2E_FIXTURES", "BODYCOUNT_E2E_ALLOW_PRODUCTION_BUILD"])(
    "no deploy, start or env file turns %s on",
    (name) => {
      const files = [
        "package.json",
        "next.config.ts",
        "Dockerfile",
        "vercel.json",
        ".env",
        ".env.local",
        ".env.production",
        ".env.example",
      ].filter((f) => existsSync(join(ROOT, f)));
      for (const f of files) expect(read(join(ROOT, f)), f).not.toContain(name);
      // Only the e2e job may set it, and only through playwright.config.ts (not in the workflow).
      expect(read(join(ROOT, ".github/workflows/ci.yml"))).not.toContain(name);
      expect(read(join(ROOT, "playwright.config.ts"))).toContain(name);
    },
  );

  // Owner decision 2026-12-16: Base mainnet trading exists but stays off unless the deployment
  // itself sets the switch. Nothing in the repository may turn it on.
  it("the mainnet trading switch is read only by its module, and nothing in the repository turns it on", () => {
    const name = "BODYCOUNT_MAINNET_TRADING";
    const bad = source
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .filter((f) => read(f).includes(name))
      .map((f) => rel(f).split("\\").join("/"))
      .filter((f) => f !== "src/server/trade/mainnet.ts");
    expect(bad).toEqual([]);
    const files = [
      "package.json",
      "next.config.ts",
      "Dockerfile",
      "vercel.json",
      ".env",
      ".env.local",
      ".env.production",
      ".env.example",
      "playwright.config.ts",
      "vitest.config.mts",
      "vitest.setup.ts",
      ".github/workflows/ci.yml",
    ].filter((f) => existsSync(join(ROOT, f)));
    for (const f of files) expect(read(join(ROOT, f)), f).not.toContain(name);
  });

  it("root config and env files do not expose variables to the browser", () => {
    expect(nextConfigLeaks(read(join(ROOT, "next.config.ts")))).toEqual([]);
    const envFiles = [".env.example", ".env", ".env.local", ".env.production"].filter((f) =>
      existsSync(join(ROOT, f)),
    );
    for (const f of envFiles) expect(read(join(ROOT, f)), f).not.toMatch(/^\s*NEXT_PUBLIC_/m);
    for (const f of ["package.json", "playwright.config.ts", "vitest.config.mts"]) {
      expect(read(join(ROOT, f)), f).not.toContain("NEXT_PUBLIC_");
    }
  });
});
