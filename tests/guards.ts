/**
 * Detectors used by the security guard tests. They parse code with the TypeScript compiler
 * (not regexes over text) so comments, formatting and re-exports cannot hide a violation.
 *
 * These are tripwires for common mistakes, NOT proof of security. See docs/SECURITY.md.
 * Lives outside `src/` on purpose so the guards never scan themselves.
 */
import { builtinModules } from "node:module";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

export const ROOT = process.cwd();
export const SRC = join(ROOT, "src");

export const rel = (file: string) => relative(ROOT, file);
export const read = (file: string) => readFileSync(file, "utf8");
/** Test files, and the fakes that only tests import (`__testing__/`). Never imported by the app. */
export const isTestFile = (file: string) =>
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) || /(^|[\\/])__testing__[\\/]/.test(file);
export const isCodeFile = (file: string) => /\.[cm]?[jt]sx?$/.test(file);

export function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Every non-test source file under src/. */
export const sourceFiles = () => walk(SRC).filter((f) => isCodeFile(f) && !isTestFile(f));

export function parse(code: string, fileName = "file.tsx"): ts.SourceFile {
  const kind = /\.[cm]?js$/.test(fileName)
    ? ts.ScriptKind.JS
    : /x$/.test(fileName)
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS;
  return ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, kind);
}

function visit(node: ts.Node, fn: (n: ts.Node) => void) {
  fn(node);
  ts.forEachChild(node, (child) => visit(child, fn));
}

// ---- directives -------------------------------------------------------------------------------

/** File-level directives ("use client", "use server"): comments before them are fine. */
export function fileDirectives(sf: ts.SourceFile): string[] {
  const found: string[] = [];
  for (const statement of sf.statements) {
    if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) {
      found.push(statement.expression.text);
    } else break;
  }
  return found;
}

export const isClientModule = (sf: ts.SourceFile) => fileDirectives(sf).includes("use client");

/** True if a "use server" directive appears anywhere: file level or inside a function. */
export function usesServerActions(sf: ts.SourceFile): boolean {
  let found = false;
  visit(sf, (n) => {
    if (
      ts.isExpressionStatement(n) &&
      ts.isStringLiteral(n.expression) &&
      n.expression.text === "use server"
    ) {
      found = true;
    }
  });
  return found;
}

// ---- exports ----------------------------------------------------------------------------------

function bindingNames(name: ts.BindingName, into: string[]) {
  if (ts.isIdentifier(name)) into.push(name.text);
  else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bindingNames(el.name, into);
}

/** Names a module exports, however they are written. "*" = `export * from`, "default" = default. */
export function exportedNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const exported = (n: ts.Node) =>
    ts.canHaveModifiers(n) &&
    ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  const isDefault = (n: ts.Node) =>
    ts.canHaveModifiers(n) &&
    ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);

  for (const s of sf.statements) {
    if (ts.isExportDeclaration(s)) {
      if (!s.exportClause) names.add("*");
      else if (ts.isNamespaceExport(s.exportClause)) names.add(s.exportClause.name.text);
      else for (const el of s.exportClause.elements) names.add(el.name.text); // the EXPORTED name
    } else if (ts.isExportAssignment(s)) {
      names.add("default");
    } else if (exported(s)) {
      if (ts.isVariableStatement(s)) {
        const out: string[] = [];
        for (const d of s.declarationList.declarations) bindingNames(d.name, out);
        out.forEach((n) => names.add(n));
      } else if (
        (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isEnumDeclaration(s)) &&
        s.name
      ) {
        names.add(isDefault(s) ? "default" : s.name.text);
      } else if (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) {
        names.add("default");
      }
    }
  }
  return names;
}

/** Initializer of `export const <name> = <expr>`, if written that way. */
export function exportedInitializer(sf: ts.SourceFile, name: string): ts.Expression | undefined {
  for (const s of sf.statements) {
    if (!ts.isVariableStatement(s)) continue;
    if (!ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const d of s.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === name) return d.initializer;
    }
  }
  return undefined;
}

export function isCallTo(expr: ts.Expression | undefined, fn: string): boolean {
  return (
    !!expr &&
    ts.isCallExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === fn
  );
}

// ---- route handlers ---------------------------------------------------------------------------

const ROUTE_CONFIG_EXPORTS = new Set([
  "GET",
  "dynamic",
  "dynamicParams",
  "revalidate",
  "fetchCache",
  "maxDuration",
  "preferredRegion",
  "generateStaticParams",
]);

export const isRouteFile = (file: string) => /(^|[\\/])route\.[cm]?[jt]sx?$/.test(file);

/**
 * The only routes that may accept POST (Bodycount's launch flow: a prompt, a logo of up to 1 MB
 * and a launch preparation are too large or too costly for a cross-site GET). Each POST must be
 * `export const POST = protectedPost(...)`, which requires a same-origin JSON request (see
 * src/server/security/api.ts and docs/SECURITY.md). Adding a route means editing this list.
 */
export const POST_ROUTES: readonly string[] = [
  "src/app/api/launch/concept/route.ts",
  "src/app/api/launch/logo/route.ts",
  "src/app/api/launch/prepare/route.ts",
  // Solana (owner decision 29 Dec 2026, "Build it"): a launch carries the logo (up to 1 MB), and
  // setup and claims build a transaction for the person's own wallet. Same protectedPost rules.
  "src/app/api/sol/launch/route.ts",
  "src/app/api/sol/setup/route.ts",
  "src/app/api/sol/claim/route.ts",
];

/** Violations for one route handler file. Empty array = compliant. */
export function routeViolations(code: string, fileName = "route.ts"): string[] {
  const sf = parse(code, fileName);
  const problems: string[] = [];
  const names = exportedNames(sf);
  const postAllowed = POST_ROUTES.some((r) => fileName.replaceAll("\\", "/").endsWith(r));
  const extras = [...names].filter(
    (n) => !ROUTE_CONFIG_EXPORTS.has(n) && !(postAllowed && n === "POST"),
  );
  if (extras.length) {
    problems.push(
      `exports ${extras.join(", ")}: only GET (wrapped in protectedGet), POST on an approved launch route (wrapped in protectedPost) and route config are allowed`,
    );
  }
  if (postAllowed) {
    if (!names.has("POST")) problems.push("does not export POST");
    else if (!isCallTo(exportedInitializer(sf, "POST"), "protectedPost")) {
      problems.push("POST must be declared as `export const POST = protectedPost(...)`");
    }
    if (names.has("GET") && !isCallTo(exportedInitializer(sf, "GET"), "protectedGet")) {
      problems.push("GET must be declared as `export const GET = protectedGet(...)`");
    }
    return problems;
  }
  if (!names.has("GET")) problems.push("does not export GET");
  else if (!isCallTo(exportedInitializer(sf, "GET"), "protectedGet")) {
    problems.push("GET must be declared as `export const GET = protectedGet(...)`");
  }
  return problems;
}

// ---- imports and the server boundary ----------------------------------------------------------

export function importSpecifiers(sf: ts.SourceFile): string[] {
  const specs: string[] = [];
  visit(sf, (n) => {
    if (
      ts.isImportEqualsDeclaration(n) &&
      ts.isExternalModuleReference(n.moduleReference) &&
      ts.isStringLiteralLike(n.moduleReference.expression)
    ) {
      specs.push(n.moduleReference.expression.text); // import x = require("pkg")
    } else if (
      (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) &&
      n.moduleSpecifier &&
      ts.isStringLiteral(n.moduleSpecifier)
    ) {
      specs.push(n.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(n) &&
      n.arguments.length === 1 &&
      ts.isStringLiteralLike(n.arguments[0])
    ) {
      const callee = n.expression;
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === "require")
      ) {
        specs.push(n.arguments[0].text);
      }
    }
  });
  return specs;
}

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];

/** Resolve "@/x" and relative specifiers to a file; null for packages or unresolvable. */
export function resolveModule(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  const candidates = [
    base,
    ...EXTENSIONS.map((e) => base + e),
    ...EXTENSIONS.map((e) => join(base, `index${e}`)),
  ];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null;
}

export function isServerModule(file: string, sf: ts.SourceFile): boolean {
  return (
    rel(file).split("\\").join("/").startsWith("src/server/") ||
    importSpecifiers(sf).includes("server-only")
  );
}

/**
 * From a client component, follow imports transitively. Returns the import chain to the first
 * server-only module reached, or null if the client graph never touches server code.
 */
export function findServerLeak(
  clientFile: string,
  readFile: (f: string) => string = read,
): string[] | null {
  const seen = new Set<string>();
  const queue: string[][] = [[clientFile]];
  while (queue.length) {
    const chain = queue.shift()!;
    const file = chain[chain.length - 1];
    if (seen.has(file)) continue;
    seen.add(file);
    const sf = parse(readFile(file), file);
    if (chain.length > 1 && isServerModule(file, sf)) return chain;
    for (const spec of importSpecifiers(sf)) {
      if (spec === "server-only") return [...chain, "server-only"];
      const target = resolveModule(file, spec);
      if (target && isCodeFile(target)) queue.push([...chain, target]);
    }
  }
  return null;
}

// ---- dangerous sinks and secrets --------------------------------------------------------------

/** Patterns that must not appear in application source. Text-based on purpose: any mention fails. */
export const FORBIDDEN_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "raw HTML injection (dangerouslySetInnerHTML)", re: /dangerouslySetInnerHTML/ },
  {
    name: "raw HTML sink (innerHTML/outerHTML assignment, insertAdjacentHTML, createContextualFragment)",
    re: /\.(inner|outer)HTML\s*=|insertAdjacentHTML|createContextualFragment/,
  },
  { name: "document.write", re: /document\s*\.\s*write(ln)?\s*\(/ },
  { name: "iframe srcdoc", re: /\bsrcdoc\b/ },
  {
    name: "dynamic code evaluation (eval, new Function, Function(), string timers)",
    re: /\beval\s*\(|new\s+Function\s*\(|(^|[^.\w$])Function\s*\(|\bset(Timeout|Interval)\s*\(\s*["'`]/,
  },
  { name: "NEXT_PUBLIC_ variable (exposed to the browser)", re: /NEXT_PUBLIC_/ },
  {
    name: "key / seed-phrase handling",
    re: /privateKey|private_key|secretKey|mnemonic|seed\s*phrase/i,
  },
  {
    name: "browser storage or cookies",
    re: /\b(localStorage|sessionStorage|indexedDB)\b|document\s*\.\s*cookie/,
  },
];

export function forbiddenPatternHits(code: string): string[] {
  return FORBIDDEN_PATTERNS.filter(({ re }) => re.test(code)).map(({ name }) => name);
}

/** `process.env` is only allowed in server-side code. */
export const mayReadProcessEnv = (file: string) => {
  const r = rel(file).split("\\").join("/");
  return r.startsWith("src/server/") || r === "src/proxy.ts";
};

/** next.config must not inline values into the client bundle via `env`. */
export function nextConfigLeaks(code: string): string[] {
  const sf = parse(code, "next.config.ts");
  const problems: string[] = [];
  visit(sf, (n) => {
    if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name)) {
      if (n.name.text === "env")
        problems.push("`env` option inlines values into the client bundle");
      if (n.name.text === "publicRuntimeConfig")
        problems.push("`publicRuntimeConfig` is sent to the browser");
    }
  });
  if (/NEXT_PUBLIC_/.test(code)) problems.push("NEXT_PUBLIC_ variable");
  return problems;
}

// ---- pages: rate-limit guard and tax disclosure -----------------------------------------------

function callNames(sf: ts.SourceFile): { name: string; pos: number }[] {
  const out: { name: string; pos: number }[] = [];
  visit(sf, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      out.push({ name: n.expression.text, pos: n.getStart(sf) });
    }
  });
  return out;
}

/**
 * Page entry files. A share card (`opengraph-image`, `twitter-image`) is its own request, like a
 * page, so it follows the same rule: guard once, then load.
 */
export const isPageFile = (file: string) =>
  /(^|[\\/])(page|opengraph-image|twitter-image)\.tsx?$/.test(file) &&
  !/[\\/]app[\\/]api[\\/]/.test(file);

/**
 * A page that reads data must (1) reach it only through the loaders in src/server/pages, never the
 * provider directly, and (2) call guardPage() exactly once, before the first loader call.
 */
export function pageViolations(
  code: string,
  fileName = "page.tsx",
  /** True when the page renders a data-loading component, so it must guard even if it imports no loader itself. */
  opts: { rendersDataComponent?: boolean } = {},
): string[] {
  const sf = parse(code, fileName);
  const specs = importSpecifiers(sf);
  const problems: string[] = [];
  if (specs.some((s) => s === "@/server/providers" || s.startsWith("@/server/providers/"))) {
    problems.push("imports the provider directly; use a loader in src/server/pages");
  }
  const usesLoader =
    opts.rendersDataComponent ||
    specs.some((s) => s.startsWith("@/server/pages/") && !s.endsWith("/clock"));
  if (!usesLoader) return problems;
  const calls = callNames(sf);
  const guards = calls.filter((c) => c.name === "guardPage");
  if (guards.length !== 1)
    problems.push(`calls guardPage ${guards.length} times (must be exactly once)`);
  const firstLoader = calls.find((c) => /^load[A-Z]/.test(c.name));
  if (firstLoader && guards[0] && guards[0].pos > firstLoader.pos) {
    problems.push("calls a loader before guardPage()");
  }
  if (!specs.includes("@/server/security/page-guard")) problems.push("does not import guardPage");
  return problems;
}

const isTypeOnlyImport = (d: ts.ImportDeclaration) => {
  const c = d.importClause;
  if (!c) return false; // `import "x"` runs the module
  if (c.isTypeOnly) return true;
  if (c.name) return false;
  const b = c.namedBindings;
  return (
    !!b && ts.isNamedImports(b) && b.elements.length > 0 && b.elements.every((e) => e.isTypeOnly)
  );
};

/** Import specifiers that exist at runtime (type-only imports are erased and do not count). */
export function runtimeImportSpecifiers(sf: ts.SourceFile): string[] {
  const all = importSpecifiers(sf);
  for (const d of sf.statements) {
    if (ts.isImportDeclaration(d) && ts.isStringLiteral(d.moduleSpecifier) && isTypeOnlyImport(d)) {
      const i = all.indexOf(d.moduleSpecifier.text);
      if (i >= 0) all.splice(i, 1);
    }
  }
  return all;
}

/** Names of loaders (`loadX`) a file imports from src/server/pages. */
function importedLoaderNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const d of sf.statements) {
    if (!ts.isImportDeclaration(d) || !ts.isStringLiteral(d.moduleSpecifier)) continue;
    const spec = d.moduleSpecifier.text;
    if (!spec.startsWith("@/server/pages/") || spec.endsWith("/clock")) continue;
    const b = d.importClause?.namedBindings;
    if (b && ts.isNamedImports(b)) {
      for (const e of b.elements) if (/^load[A-Z]/.test(e.name.text)) names.add(e.name.text);
    }
  }
  return names;
}

/** True when the file calls a page loader (so it loads data on behalf of a page). */
export function callsPageLoader(code: string, fileName = "x.tsx"): boolean {
  const sf = parse(code, fileName);
  const loaders = importedLoaderNames(sf);
  return callNames(sf).some((c) => loaders.has(c.name));
}

const PROVIDER_RUNTIME_OK = new Set([
  "@/server/providers/types",
  "@/server/providers/fixture-mode",
]);

/**
 * Rules for every UI file that is NOT a page.tsx (components, helpers in src/app, layouts):
 *  - never import the provider at runtime (types and the fixture banner flag are fine);
 *  - a file that calls a page loader must live in src/app (components receive data as props), must
 *    receive the page guard's proof (`PageAccess`) and must not call guardPage itself: only the
 *    page does, once.
 */
export function dataComponentViolations(code: string, fileName = "component.tsx"): string[] {
  const sf = parse(code, fileName);
  const problems: string[] = [];
  const runtime = runtimeImportSpecifiers(sf);
  if (
    runtime.some(
      (s) =>
        (s === "@/server/providers" || s.startsWith("@/server/providers/")) &&
        !PROVIDER_RUNTIME_OK.has(s),
    )
  ) {
    problems.push("imports the provider at runtime; use a loader in src/server/pages");
  }
  if (!callsPageLoader(code, fileName)) return problems;
  if (!/(^|[\\/])src[\\/]app[\\/]/.test(fileName) && !/^app[\\/]/.test(fileName)) {
    problems.push("calls a page loader outside src/app; components must receive data as props");
  }
  if (callNames(sf).some((c) => c.name === "guardPage")) {
    problems.push("calls guardPage; only the page itself may, exactly once");
  }
  const importsAccess = sf.statements.some(
    (d) =>
      ts.isImportDeclaration(d) &&
      ts.isStringLiteral(d.moduleSpecifier) &&
      d.moduleSpecifier.text === "@/server/security/page-guard" &&
      d.importClause?.namedBindings &&
      ts.isNamedImports(d.importClause.namedBindings) &&
      d.importClause.namedBindings.elements.some((e) => e.name.text === "PageAccess"),
  );
  if (!importsAccess) problems.push("loads data without receiving PageAccess from the page guard");
  return problems;
}

/** Exported loaders in src/server/pages must take `PageAccess` first, so the guard cannot be skipped. */
export function loaderViolations(code: string, fileName = "loader.ts"): string[] {
  const sf = parse(code, fileName);
  const problems: string[] = [];
  for (const s of sf.statements) {
    if (!ts.isFunctionDeclaration(s) || !s.name || !/^load[A-Z]/.test(s.name.text)) continue;
    if (!ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const first = s.parameters[0];
    const type =
      first?.type && ts.isTypeReferenceNode(first.type) ? first.type.typeName.getText(sf) : "";
    if (type !== "PageAccess")
      problems.push(`${s.name.text} does not take PageAccess as its first parameter`);
  }
  return problems;
}

/**
 * UI that shows a token's tax (reads `.tax`, or renders <TaxBadge>) must also carry the tax
 * explanation: import TaxNote or TAX_NOTE. Tax is never the total cost of a trade.
 */
export function taxNoteViolations(code: string, fileName = "file.tsx"): string[] {
  const sf = parse(code, fileName);
  let showsTax = false;
  visit(sf, (n) => {
    if (ts.isPropertyAccessExpression(n) && n.name.text === "tax") showsTax = true;
    if (
      (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) &&
      n.tagName.getText(sf) === "TaxBadge"
    ) {
      showsTax = true;
    }
  });
  if (!showsTax) return [];
  const imported = sf.statements.filter(ts.isImportDeclaration).flatMap((d) => {
    const b = d.importClause?.namedBindings;
    return b && ts.isNamedImports(b) ? b.elements.map((e) => e.name.text) : [];
  });
  return imported.includes("TaxNote") || imported.includes("TAX_NOTE")
    ? []
    : ["shows tax without importing TaxNote or TAX_NOTE"];
}

// ---- wallet boundary (Phase 3: connect and read only) -----------------------------------------

/** The one module allowed to name wallet RPC methods and to call a provider. */
export const WALLET_RPC_FILE = "src/lib/wallet/rpc.ts";
/**
 * The one server module that makes JSON-RPC reads for the trade registry (Phase 4.1), and the
 * only methods it may name. It reads the chain; it never talks to a wallet.
 */
export const SERVER_RPC_FILE = "src/server/trade/chain-rpc.ts";
export const SERVER_RPC_METHODS: readonly string[] = [
  "eth_chainId",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_call",
  // Phase 4.5b PR A (owner decision D8, read-only): follow a transaction the person's wallet sent.
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
  // Phase 4.5b PR C (owner decision D8, read-only): the ETH balance and transaction count of the
  // account that sent a sell, at its block and the block before, to measure the ETH it received.
  "eth_getBalance",
  "eth_getTransactionCount",
];
const WALLET_METHOD_PREFIX = /^(eth|wallet|personal|net|web3)_/;

/**
 * Wallet RPC method names and provider calls may exist only in the wallet RPC module, and the
 * names there must be on the allowlist. Catches signing, transactions, approvals, token watching,
 * add-chain and balance calls added elsewhere, including a name built by joining strings, a
 * provider read straight off `window.ethereum`, and `.request(` / `.sendAsync(` anywhere else.
 * `file` is repo-relative with forward slashes. A tripwire, not proof: a determined author can
 * evade it, which is what code review and the separate Phase 4 security review are for.
 */
export function walletBoundaryViolations(
  code: string,
  file: string,
  allowedMethods: readonly string[],
): string[] {
  const sf = parse(code, file);
  const inRpc = file === WALLET_RPC_FILE;
  const inServerRpc = file === SERVER_RPC_FILE;
  const inWallet = file.startsWith("src/lib/wallet/");
  const problems: string[] = [];
  visit(sf, (n) => {
    let text: string | null = null;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) text = n.text;
    else if (ts.isTemplateHead(n)) text = n.text;
    if (text !== null && WALLET_METHOD_PREFIX.test(text)) {
      if (inServerRpc) {
        if (!SERVER_RPC_METHODS.includes(text))
          problems.push(`RPC method "${text}" is not on the server read allowlist`);
      } else if (!inRpc) problems.push(`wallet method name "${text}" outside ${WALLET_RPC_FILE}`);
      else if (!allowedMethods.includes(text))
        problems.push(`wallet method "${text}" is not on the allowlist`);
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)
          ? callee.argumentExpression.text
          : null;
      if ((name === "request" || name === "sendAsync") && !inRpc)
        problems.push(`provider call .${name}() outside ${WALLET_RPC_FILE}`);
    }
    if (
      !inWallet &&
      ((ts.isPropertyAccessExpression(n) && n.name.text === "ethereum") ||
        (ts.isElementAccessExpression(n) &&
          ts.isStringLiteralLike(n.argumentExpression) &&
          n.argumentExpression.text === "ethereum"))
    ) {
      problems.push("window.ethereum read outside src/lib/wallet/");
    }
    // Generic access to the wallet RPC module. These names no longer exist as exports; naming them
    // anywhere else means someone is re-adding a generic path (or reaching for the method list).
    if (ts.isIdentifier(n) && GENERIC_WALLET_NAMES.has(n.text) && !inRpc) {
      problems.push(`generic wallet RPC name "${n.text}" outside ${WALLET_RPC_FILE}`);
    }
    // Indexing the method list (WALLET_METHODS[5], WALLET_METHODS.at(-1)) is how a method name is
    // obtained without writing its literal. Not allowed anywhere, the RPC module included.
    if (
      ts.isElementAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "WALLET_METHODS"
    ) {
      problems.push("WALLET_METHODS indexed (a method name picked without its literal)");
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "WALLET_METHODS" &&
      n.name.text !== "includes"
    ) {
      problems.push(`WALLET_METHODS.${n.name.text} (only .includes is allowed, in the RPC module)`);
    }
    // Importing the RPC module: only approved names, and never as a namespace (rpc[name]).
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text;
      if (/(^|\/)rpc$/.test(spec) && !inRpc) {
        const b = n.importClause?.namedBindings;
        if (b && ts.isNamespaceImport(b))
          problems.push("namespace import of the wallet RPC module");
        if (b && ts.isNamedImports(b)) {
          for (const e of b.elements) {
            const name = (e.propertyName ?? e.name).text;
            if (!WALLET_RPC_APPROVED_EXPORTS.includes(name))
              problems.push(`import of "${name}" from the wallet RPC module is not approved`);
            else if (WALLET_SEND_EXPORTS.includes(name) && file !== WALLET_SEND_CALLER_FILE)
              problems.push(
                `import of "${name}" from the wallet RPC module outside ${WALLET_SEND_CALLER_FILE}`,
              );
          }
        }
      }
    }
  });
  return problems;
}

/**
 * Phase 4.5b PR A: the one wallet send (owner-approved for implementation and local fork testing
 * only). `sendVerifiedBuy` and its refusal error may be imported by the wallet controller and
 * nothing else, which re-reads the chain and account immediately before calling it.
 */
export const WALLET_SEND_EXPORTS: readonly string[] = [
  "sendVerifiedBuy",
  "BuyRefusedError",
  // Phase 4.5b PR C (owner-approved for implementation and local fork testing only): the sell and
  // its two exact approvals. Same rule: only the wallet controller may import them.
  "sendVerifiedSell",
  "sendTokenApproval",
  "sendPermit2Approval",
  // PR #33 follow-up (M-2, owner-requested 2026-12-16, fork only): the two revocations, which can
  // only set an approval back to zero. Same rule.
  "sendTokenRevoke",
  "sendPermit2Revoke",
  // Bodycount: one verified Clanker launch and one claim of the sender's own ETH creator fees.
  "sendVerifiedLaunch",
  "sendFeeClaim",
];
export const WALLET_SEND_CALLER_FILE = "src/lib/wallet/controller.ts";
/** The one wallet method that sends, and the one (private) function allowed to name it. */
export const WALLET_SEND_METHOD = "eth_sendTransaction";
export const WALLET_SEND_FUNCTION = "submitVerified";
/** The only functions that may call `submitVerified`, each of which checks one fixed shape. */
export const WALLET_VERIFIED_SENDERS: readonly string[] = [
  "sendVerifiedBuy",
  "sendVerifiedSell",
  "sendTokenApproval",
  "sendPermit2Approval",
  "sendTokenRevoke",
  "sendPermit2Revoke",
  "sendVerifiedLaunch",
  "sendFeeClaim",
];

/** Names that used to give generic wallet access, or that would again. */
const GENERIC_WALLET_NAMES = new Set(["walletRequest", "callToken", "WALLET_METHODS"]);

/**
 * Everything `src/lib/wallet/rpc.ts` may export (values and types). Adding an export means editing
 * this list in a reviewed change; none of them takes a method name or free-form request.
 */
export const WALLET_RPC_APPROVED_EXPORTS: readonly string[] = [
  "BALANCE_OF_SELECTOR",
  "BASE_CHAIN_ID_HEX",
  "DECIMALS_CALLDATA",
  "MAX_DECIMALS",
  "WALLET_METHODS",
  "WalletMethod",
  "Eip1193Provider",
  "WalletDataError",
  // Phase 4.5b PR A: the one send, its request type and its refusal (WALLET_SEND_EXPORTS).
  "BuyRefusedError",
  "VerifiedBuyRequest",
  "sendVerifiedBuy",
  // Phase 4.5b PR C: the sell and its two exact approvals, with their request types.
  "VerifiedSellRequest",
  "sendVerifiedSell",
  "TokenApprovalRequest",
  "sendTokenApproval",
  "Permit2ApprovalRequest",
  "sendPermit2Approval",
  // PR #33 follow-up (M-2): the two zero-only revocations and their request type.
  "RevokeRequest",
  // Base mainnet trading (owner decision 2026-12-16): the network a verified send names. A type
  // only; "base" is accepted by submitVerified for chain id 8453 and nothing else.
  "SendNetwork",
  "sendTokenRevoke",
  "sendPermit2Revoke",
  // Bodycount: the launch and the fee claim, with their request types.
  "VerifiedLaunchRequest",
  "sendVerifiedLaunch",
  "FeeClaimRequest",
  "sendFeeClaim",
  "WalletErrorKind",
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
  "switchToBase",
  "walletErrorKind",
];

const enclosingFunctionName = (node: ts.Node): string | null => {
  for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p)) return p.name?.text ?? null;
  }
  return null;
};

/**
 * Structure of the wallet RPC module itself: no generic export, every provider call names a
 * literal method, `eth_call` is reachable only from `callToken`, and `callToken` only from the two
 * token readers. `send` and `callToken` may not be passed around as values. A tripwire, like the
 * rest: it checks the shape a reviewer would otherwise have to check by eye.
 */
export function walletRpcModuleViolations(code: string): string[] {
  const sf = parse(code, WALLET_RPC_FILE);
  const problems: string[] = [];
  const exported: string[] = [];
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st)) {
      if (!st.exportClause || st.moduleSpecifier) problems.push("re-export or `export *`");
      else if (ts.isNamedExports(st.exportClause))
        for (const e of st.exportClause.elements) exported.push(e.name.text);
      continue;
    }
    if (ts.isExportAssignment(st)) {
      problems.push("default export");
      continue;
    }
    if (
      !ts.getModifiers(st as ts.HasModifiers)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue;
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name)) exported.push(d.name.text);
        else problems.push("destructured export");
    } else if (
      (ts.isFunctionDeclaration(st) ||
        ts.isClassDeclaration(st) ||
        ts.isInterfaceDeclaration(st) ||
        ts.isTypeAliasDeclaration(st) ||
        ts.isEnumDeclaration(st)) &&
      st.name
    ) {
      exported.push(st.name.text);
    } else problems.push("unrecognised export");
  }
  for (const name of exported)
    if (!WALLET_RPC_APPROVED_EXPORTS.includes(name))
      problems.push(`export "${name}" is not on the approved list`);

  visit(sf, (n) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const callee = n.expression.text;
      if (callee === "send") {
        const method = n.arguments[1];
        if (!method || !ts.isStringLiteral(method)) {
          problems.push("send() called without a string-literal method");
        } else if (method.text === "eth_call" && enclosingFunctionName(n) !== "callToken") {
          problems.push("eth_call sent from outside callToken");
        } else if (
          method.text === WALLET_SEND_METHOD &&
          enclosingFunctionName(n) !== WALLET_SEND_FUNCTION
        ) {
          problems.push(`${WALLET_SEND_METHOD} sent from outside ${WALLET_SEND_FUNCTION}`);
        }
      }
      if (
        callee === WALLET_SEND_FUNCTION &&
        !WALLET_VERIFIED_SENDERS.includes(enclosingFunctionName(n) ?? "")
      ) {
        problems.push(`${WALLET_SEND_FUNCTION} called from outside the verified senders`);
      }
      if (
        callee === "callToken" &&
        !["readTokenBalance", "readTokenDecimals"].includes(enclosingFunctionName(n) ?? "")
      ) {
        problems.push("callToken called from outside readTokenBalance/readTokenDecimals");
      }
    }
    // `send` / `callToken` used as a value (passed, stored, aliased) rather than called.
    if (
      ts.isIdentifier(n) &&
      (n.text === "send" || n.text === "callToken" || n.text === WALLET_SEND_FUNCTION)
    ) {
      const parent = n.parent;
      const isDeclaration = ts.isFunctionDeclaration(parent) && parent.name === n;
      const isCallee = ts.isCallExpression(parent) && parent.expression === n;
      if (!isDeclaration && !isCallee) problems.push(`"${n.text}" used as a value`);
    }
  });
  return problems;
}

/** Packages that would add a wallet stack or a signing capability: each needs its own review. */
export const BANNED_WALLET_PACKAGES = [
  /^wagmi$/,
  /^@wagmi\//,
  /^@walletconnect\//,
  /^@reown\//,
  /^@web3modal\//,
  /^@rainbow-me\//,
  /^@coinbase\/wallet/,
  /^@metamask\//,
  /^ethers$/,
  /^web3$/,
  /^@safe-global\//,
  // Alternate signing-capable or key-handling stacks (Phase 4.1 review, L1). viem's own
  // dependencies (ox, @noble/*, @scure/*) are listed because they can sign, derive keys and
  // sign typed data; the app may only use viem for the encoding names approved in
  // VIEM_APPROVED_IMPORTS, never reach into these directly or declare them itself.
  /^ox$/,
  /^@noble\//,
  /^@scure\//,
  /^@ethersproject\//,
  /^@ethereumjs\//,
  /^ethereumjs-/,
  /^ethereum-cryptography$/,
  /^elliptic$/,
  /^secp256k1$/,
  /^@thirdweb-dev\//,
  /^thirdweb$/,
  /^web3-/,
  /^@web3-react\//,
  /^@wallet-standard\//,
  /^@privy-io\//,
  /^@dynamic-labs\//,
  /^@particle-network\//,
  /^@zerodev\//,
  /^@account-abstraction\//,
  /^permissionless$/,
];
export const bannedWalletPackage = (name: string) =>
  BANNED_WALLET_PACKAGES.some((re) => re.test(name));

// ---- server-side chain reads and viem (Phase 4.1) ---------------------------------------------

export const SERVER_RPC_APPROVED_EXPORTS: readonly string[] = [
  "ChainRpcOptions",
  "DEFAULT_RPC_OPTIONS",
  "PIN_DEPTH",
  "createChainReader",
  // Phase 4.5b PR A: read-only lookup of one sent transaction by hash.
  "createTxReader",
];

/**
 * Structure of the server chain-read module: no generic export, every `post(` names a literal
 * method from the read allowlist, and `post` / the method list are never used as values or
 * indexed. Same idea (and same limits) as walletRpcModuleViolations: a tripwire for the shape a
 * reviewer would otherwise check by eye.
 */
export function serverRpcModuleViolations(code: string): string[] {
  const sf = parse(code, SERVER_RPC_FILE);
  const problems: string[] = [];
  const exported: string[] = [];
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st)) {
      if (!st.exportClause || st.moduleSpecifier) problems.push("re-export or `export *`");
      else if (ts.isNamedExports(st.exportClause))
        for (const e of st.exportClause.elements) exported.push(e.name.text);
      continue;
    }
    if (ts.isExportAssignment(st)) {
      problems.push("default export");
      continue;
    }
    if (
      !ts.getModifiers(st as ts.HasModifiers)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      continue;
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name)) exported.push(d.name.text);
        else problems.push("destructured export");
    } else if (
      (ts.isFunctionDeclaration(st) ||
        ts.isClassDeclaration(st) ||
        ts.isInterfaceDeclaration(st) ||
        ts.isTypeAliasDeclaration(st) ||
        ts.isEnumDeclaration(st)) &&
      st.name
    ) {
      exported.push(st.name.text);
    } else problems.push("unrecognised export");
  }
  for (const name of exported)
    if (!SERVER_RPC_APPROVED_EXPORTS.includes(name))
      problems.push(`export "${name}" is not on the approved list`);

  const enclosingFunction = (n: ts.Node): string | null => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
    }
    return null;
  };
  // Every function that puts a request on the wire. `post` and `send` take the method as their
  // second argument; `postCall` is `eth_call` only and takes none.
  const SENDERS = ["post", "send"];
  let simulationDefs = 0;
  let simulateMethods = 0;
  visit(sf, (n) => {
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      SENDERS.includes(n.expression.text)
    ) {
      const callee = n.expression.text;
      const method = n.arguments[1];
      // The one place a method name may travel as a value: `post` handing its own parameter to
      // `send`. Everything that CALLS post/send names the method as a literal.
      const forwarded =
        callee === "send" &&
        enclosingFunction(n) === "post" &&
        method !== undefined &&
        ts.isIdentifier(method) &&
        method.text === "method";
      if (forwarded) {
        // fine
      } else if (!method || !ts.isStringLiteral(method)) {
        problems.push(`${callee}() called without a string-literal method`);
      } else if (!SERVER_RPC_METHODS.includes(method.text)) {
        problems.push(
          `${callee}() called with "${method.text}", which is not on the read allowlist`,
        );
      }
    }
    if (ts.isIdentifier(n) && [...SENDERS, "postCall"].includes(n.text)) {
      const parent = n.parent;
      const isDeclaration = ts.isFunctionDeclaration(parent) && parent.name === n;
      const isCallee = ts.isCallExpression(parent) && parent.expression === n;
      if (!isDeclaration && !isCallee) problems.push(`"${n.text}" used as a value`);
    }
    // An eth_call that names a sender, value, gas or state override is a simulation of a
    // transaction, not a read. The chain reader sends `{ to, data }` and nothing else.
    const fieldAllowedHere = (name: string) =>
      ONLY_IN_SIMULATION.includes(name) && enclosingFunction(n) === SIMULATION_FUNCTION;
    if (
      ts.isPropertyAssignment(n) &&
      (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) &&
      CALL_FIELDS_NOT_ALLOWED.includes(n.name.text) &&
      !fieldAllowedHere(n.name.text)
    ) {
      problems.push(
        `call field "${n.name.text}" (a read names only "to" and "data"; only ${SIMULATION_FUNCTION} may name a sender, value or balance)`,
      );
    }
    if (
      ts.isShorthandPropertyAssignment(n) &&
      CALL_FIELDS_NOT_ALLOWED.includes(n.name.text) &&
      !fieldAllowedHere(n.name.text)
    ) {
      problems.push(`call field "${n.name.text}" (a read names only "to" and "data")`);
    }
    // Inside simulationParams only these names may appear in an object: a call with a sender and
    // value, and an override of the sender's balance. Nothing else (code, storage, gas, ...).
    // Names that cannot be read statically are refused too: a computed key is allowed only as the
    // sender's own address (`[tx.from]`), and spreads, shorthand, methods, accessors, element
    // access and calls (other than `toHexQuantity`) cannot smuggle a field in.
    if (enclosingFunction(n) === SIMULATION_FUNCTION) {
      if (ts.isPropertyAssignment(n)) {
        const okName =
          (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) &&
          ["from", "to", "value", "data", "balance"].includes(n.name.text);
        const okComputed =
          ts.isComputedPropertyName(n.name) &&
          ts.isPropertyAccessExpression(n.name.expression) &&
          ts.isIdentifier(n.name.expression.expression) &&
          n.name.expression.expression.text === "tx" &&
          n.name.expression.name.text === "from";
        if (!okName && !okComputed) {
          problems.push(
            `${SIMULATION_FUNCTION} names a field outside from/to/value/data/balance (a computed key may only be [tx.from])`,
          );
        }
      }
      if (ts.isSpreadAssignment(n) || ts.isSpreadElement(n)) {
        problems.push(`${SIMULATION_FUNCTION} uses a spread`);
      }
      if (ts.isShorthandPropertyAssignment(n)) {
        problems.push(`${SIMULATION_FUNCTION} uses a shorthand property`);
      }
      if (ts.isMethodDeclaration(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n)) {
        problems.push(`${SIMULATION_FUNCTION} declares a method or accessor`);
      }
      if (ts.isElementAccessExpression(n)) {
        problems.push(`${SIMULATION_FUNCTION} uses element access`);
      }
      if (
        ts.isCallExpression(n) &&
        !(ts.isIdentifier(n.expression) && n.expression.text === "toHexQuantity")
      ) {
        problems.push(`${SIMULATION_FUNCTION} calls something other than toHexQuantity`);
      }
      // Other ways to call or build something without a plain call expression, and ways to
      // change what the name `tx` means (the computed key is only trusted as the sender's address).
      if (ts.isTaggedTemplateExpression(n)) {
        problems.push(`${SIMULATION_FUNCTION} uses a tagged template (a call in disguise)`);
      }
      if (ts.isNewExpression(n)) problems.push(`${SIMULATION_FUNCTION} uses new`);
      if (ts.isAwaitExpression(n) || ts.isYieldExpression(n)) {
        problems.push(`${SIMULATION_FUNCTION} uses await or yield`);
      }
      if (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isClassExpression(n)) {
        problems.push(`${SIMULATION_FUNCTION} declares a nested function or class`);
      }
      if (ts.isVariableDeclaration(n) || ts.isBindingElement(n)) {
        problems.push(`${SIMULATION_FUNCTION} declares a variable (it could shadow "tx")`);
      }
      if (ts.isParameter(n)) {
        const fn = n.parent;
        const names = ts.isFunctionDeclaration(fn)
          ? fn.parameters.map((q) => q.name.getText())
          : [];
        if (!ts.isFunctionDeclaration(fn) || names.join(",") !== "tx,tag") {
          problems.push(`${SIMULATION_FUNCTION} must take exactly the parameters (tx, tag)`);
        }
      }
    }
    // The method that runs the funded call must refuse anything not sealed by swap-encode.ts
    // BEFORE it builds a request: a call to `isVerifiedSimulation` must be its first statement's test.
    if (
      ts.isMethodDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === "simulateTransaction"
    ) {
      const first = n.body?.statements[0];
      const ok =
        first !== undefined &&
        ts.isIfStatement(first) &&
        first.getText().includes("isVerifiedSimulation(") &&
        first.getText().includes("throw");
      if (!ok) {
        problems.push("simulateTransaction does not start by refusing unsealed transactions");
      }
      simulateMethods += 1;
    }
    // `simulationParams` must exist exactly once and nothing may call it except the snapshot.
    if (ts.isFunctionDeclaration(n) && n.name?.text === SIMULATION_FUNCTION) simulationDefs += 1;
    if (
      ts.isElementAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "METHODS"
    ) {
      problems.push("METHODS indexed (a method name picked without its literal)");
    }
  });
  if (simulationDefs > 1) problems.push(`${SIMULATION_FUNCTION} is declared more than once`);
  if (simulateMethods > 1) problems.push("simulateTransaction is implemented more than once");
  return problems;
}

/**
 * `simulationParams` is the ONE function that may name a sender or a value, and the only override
 * it may carry is the sender's balance. These are forbidden everywhere else in the module, and the
 * rest are forbidden even there (no gas or fee fields, no nonce, no access list, no override of
 * code or storage, no block override).
 */
const SIMULATION_FUNCTION = "simulationParams";
const ONLY_IN_SIMULATION = ["from", "value", "balance"];
const CALL_FIELDS_NOT_ALLOWED = [
  "from",
  "value",
  "balance",
  "state",
  "stateDiff",
  "gas",
  "gasPrice",
  "maxFeePerGas",
  "maxPriorityFeePerGas",
  "nonce",
  "accessList",
  "stateOverride",
  "blockOverrides",
];

/**
 * The trade ABIs may contain only reads, plus the two functions that are `eth_call`-only by
 * construction: Multicall3 `aggregate3` (a read-only batch with allowFailure; no value is ever
 * attached) and the Quoter's `quoteExactInputSingle` (it reverts with its answer). Any other
 * state-changing signature (approve, transfer, execute, swap, permit, ...) fails the build.
 */
export const TRADE_ABI_FILE = "src/server/trade/abi.ts";
export const TRADE_ABI_NON_VIEW_ALLOWED: readonly string[] = [
  "aggregate3",
  "quoteExactInputSingle",
  // Phase 4.3: Universal Router `execute`, encoded only to be verified and simulated by eth_call.
  "execute",
];
export const TRADE_EXECUTE_SIGNATURE =
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable";
export function tradeAbiViolations(code: string): string[] {
  const sf = parse(code, TRADE_ABI_FILE);
  const problems: string[] = [];
  visit(sf, (n) => {
    if (!ts.isStringLiteralLike(n) || !n.text.startsWith("function ")) return;
    const m = /^function\s+(\w+)\s*\(/.exec(n.text);
    if (!m) {
      problems.push(`unparseable function signature "${n.text.slice(0, 40)}"`);
      return;
    }
    const name = m[1] ?? "";
    // Mutability sits after the parameter list: `) view returns (...)`, `) pure ...`, `) payable ...`.
    const isRead = /\)\s+(view|pure)(\s|$)/.test(n.text);
    if (!isRead && !TRADE_ABI_NON_VIEW_ALLOWED.includes(name)) {
      problems.push(`"${name}" is not a view function`);
    }
    // `execute` is allowed in exactly one shape: with a deadline. `executeSigned`, the version
    // without a deadline and any other overload are different functions or different strings.
    if (name === "execute" && n.text !== TRADE_EXECUTE_SIGNATURE) {
      problems.push(`"execute" must be exactly: ${TRADE_EXECUTE_SIGNATURE}`);
    }
  });
  return problems;
}

/**
 * Phase 4.2 builds no calldata for a router, Permit2 or a transfer. The pinned `later` contracts
 * (Universal Router, Permit2) may be named in the registry and docs, but no other trade code may
 * reference them, and no trade code may name an execution or signing function.
 */
export const TRADE_FORBIDDEN_NAMES = [
  "universalRouter",
  "permit2",
  "signTypedData",
  "signMessage",
  "sendTransaction",
  "sendRawTransaction",
  "writeContract",
  "simulateContract",
  "eth_sendTransaction",
  "eth_sign",
];
/**
 * Files that may name the pinned router: the registry (it defines it), swap.ts (it uses the address
 * as the target of a verified, SIMULATED transaction) and swap-encode.ts (the verifier that refuses
 * any other target).
 */
export const TRADE_ROUTER_FILES: readonly string[] = [
  "src/server/trade/registry.ts",
  "src/server/trade/swap.ts",
  // verifyBuyTransaction pins the target and the plan's router to the registry router
  "src/server/trade/swap-encode.ts",
  // Phase 4.5b PR A: a sent transaction counts as the person's buy only if its target is the router
  "src/server/trade/tx-status.ts",
];
/**
 * The browser's copy of the router address (Phase 4.5b PR A), so the wallet module can refuse any
 * other target. src/lib/trade/router.test.ts checks it equals the registry's.
 */
export const CLIENT_ROUTER_FILE = "src/lib/trade/router.ts";
/**
 * Phase 4.5b PR B: files that may READ Permit2's public allowance and check its code for the sell
 * preview, and only as `REGISTRY.permit2` (no local alias, no string, no other property path).
 * Nothing there approves, permits, signs or sends: the signing and sending names stay forbidden.
 */
export const TRADE_PERMIT2_READ_FILES: readonly string[] = [
  "src/server/trade/swap.ts",
  // Phase 4.5b PR C: a sent Permit2 approval counts only if its target is the pinned Permit2.
  "src/server/trade/tx-status.ts",
];
function isRegistryPermit2(n: ts.Node): boolean {
  const p = n.parent;
  return (
    ts.isIdentifier(n) &&
    p !== undefined &&
    ts.isPropertyAccessExpression(p) &&
    p.name === n &&
    ts.isIdentifier(p.expression) &&
    p.expression.text === "REGISTRY"
  );
}
export function tradeExecutionViolations(code: string, file: string): string[] {
  if (file === "src/server/trade/registry.ts") return [];
  const routerAllowed = TRADE_ROUTER_FILES.includes(file);
  const permit2ReadAllowed = TRADE_PERMIT2_READ_FILES.includes(file);
  const sf = parse(code, file);
  const problems: string[] = [];
  visit(sf, (n) => {
    const text = ts.isIdentifier(n) ? n.text : ts.isStringLiteralLike(n) ? n.text : null;
    if (text === null) return;
    for (const name of TRADE_FORBIDDEN_NAMES) {
      if (name === "universalRouter" && routerAllowed) continue;
      if (name === "permit2" && permit2ReadAllowed && isRegistryPermit2(n)) continue;
      if (text === name || (ts.isStringLiteralLike(n) && text.startsWith(`${name}(`))) {
        problems.push(`"${name}" referenced in trade code`);
      }
    }
  });
  return problems;
}

/** The only place viem may be imported, and exactly what may be imported from it. */
export const VIEM_ALLOWED_DIR = "src/server/trade/";
export const VIEM_APPROVED_IMPORTS: readonly string[] = [
  // ABI encoding and decoding, hashing. Nothing that talks to a node, a wallet or a key.
  "decodeFunctionResult",
  "decodeFunctionData",
  "decodeEventLog",
  "encodeFunctionData",
  "encodeAbiParameters",
  "keccak256",
  "parseAbi",
  // Types only.
  "Abi",
  "Hex",
];

/**
 * viem is approved for ABI encoding and typed-data handling ONLY (Phase 4.0 decision D2). So:
 * it may be imported only under src/server/trade/, only from the bare "viem" entry point (no
 * subpath such as viem/accounts or viem/chains), only as named imports from the approved list
 * (no namespace, default, side-effect, dynamic, require or re-export form), so no client, transport,
 * account, signer or wallet action can come in by name. Adding a name means editing the list in a
 * reviewed change. A tripwire, not proof: it cannot see what an approved function does inside viem.
 */
export function viemImportViolations(code: string, file: string): string[] {
  const sf = parse(code, file);
  const problems: string[] = [];
  const isViem = (spec: string) => spec === "viem" || spec.startsWith("viem/");
  const inAllowed = file.startsWith(VIEM_ALLOWED_DIR);
  visit(sf, (n) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) {
      if (!ts.isStringLiteral(n.moduleSpecifier)) return;
      const spec = n.moduleSpecifier.text;
      if (!isViem(spec)) return;
      if (!inAllowed) problems.push(`viem imported outside ${VIEM_ALLOWED_DIR}`);
      if (spec !== "viem") problems.push(`viem subpath import "${spec}"`);
      if (ts.isExportDeclaration(n)) {
        problems.push("re-export from viem");
        return;
      }
      const clause = (n as ts.ImportDeclaration).importClause;
      if (!clause) {
        problems.push("side-effect import of viem");
        return;
      }
      if (clause.name) problems.push("default import of viem");
      const b = clause.namedBindings;
      if (b && ts.isNamespaceImport(b)) problems.push("namespace import of viem");
      if (b && ts.isNamedImports(b)) {
        for (const e of b.elements) {
          const name = (e.propertyName ?? e.name).text;
          if (!VIEM_APPROVED_IMPORTS.includes(name))
            problems.push(`viem import "${name}" is not approved`);
        }
      }
    } else if (
      ts.isImportEqualsDeclaration(n) &&
      ts.isExternalModuleReference(n.moduleReference) &&
      ts.isStringLiteralLike(n.moduleReference.expression) &&
      isViem(n.moduleReference.expression.text)
    ) {
      problems.push("import-equals require of viem");
    } else if (
      ts.isCallExpression(n) &&
      n.arguments.length >= 1 &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === "require"))
    ) {
      const arg = n.arguments[0];
      if (!ts.isStringLiteralLike(arg))
        problems.push("dynamic import/require with a non-literal specifier");
      else if (isViem(arg.text)) problems.push("dynamic import or require of viem");
    }
  });
  return problems;
}

// ---- undeclared packages (Phase 4.1 review, L1) -----------------------------------------------

/** Bare specifiers that are not npm dependencies of the app but resolve at build time. */
export const IMPLICIT_PACKAGES: readonly string[] = ["server-only"];

/** "@scope/name/sub" -> "@scope/name", "name/sub" -> "name". */
export function packageRoot(spec: string): string {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

const isBuiltin = (spec: string) =>
  spec.startsWith("node:") || builtinModules.includes(packageRoot(spec));

/**
 * Every bare import in application source must name a package declared in `dependencies`.
 * Node would resolve an UNDECLARED package that happens to be hoisted into node_modules (for
 * example `ox` or `@noble/curves`, which viem pulls in and which can sign), bypassing both the
 * viem allowlist and the wallet-package ban, and no reviewer reads the lockfile for that. Covers
 * import, export-from, dynamic import(), require() and `import x = require()`; a non-literal
 * dynamic specifier is flagged because it cannot be checked. Relative paths, the "@/" alias and
 * Node built-ins are not packages. Packages named in BANNED_WALLET_PACKAGES are always flagged,
 * even if someone declares them.
 */
export function undeclaredImportViolations(
  code: string,
  file: string,
  declared: readonly string[],
): string[] {
  const sf = parse(code, file);
  const problems: string[] = [];
  for (const spec of importSpecifiers(sf)) {
    if (spec.startsWith(".") || spec.startsWith("@/") || isBuiltin(spec)) continue;
    const root = packageRoot(spec);
    if (bannedWalletPackage(root)) problems.push(`import of banned package "${root}"`);
    else if (!declared.includes(root) && !IMPLICIT_PACKAGES.includes(root))
      problems.push(`import of undeclared package "${root}"`);
  }
  visit(sf, (n) => {
    if (
      ts.isCallExpression(n) &&
      n.arguments.length >= 1 &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === "require")) &&
      !ts.isStringLiteralLike(n.arguments[0])
    ) {
      problems.push("dynamic import/require with a non-literal specifier (cannot be checked)");
    }
  });
  return problems;
}

/**
 * Only `swap.ts` may run a simulated transaction. `simulateTransaction` is a funded `eth_call` with
 * any target and data, so it is defined in exactly three places (the reader interface, its RPC
 * implementation and the test fake) and called in exactly one: swap.ts, as `snap.simulateTransaction(`.
 * Any other mention in application code (a call, an alias, a destructuring, a string key, an
 * element access) is a violation.
 */
export const SIMULATE_NAME = "simulateTransaction";
export const SIMULATE_DEFINITION_FILES: readonly string[] = [
  "src/server/trade/reader.ts",
  "src/server/trade/chain-rpc.ts",
  "src/server/trade/__testing__/chain.ts",
];
export const SIMULATE_CALLER_FILE = "src/server/trade/swap.ts";

export function simulateTransactionViolations(code: string, file: string): string[] {
  const problems: string[] = [];
  const sf = parse(code, file);
  const isDefinitionFile = SIMULATE_DEFINITION_FILES.includes(file);
  const isCallerFile = file === SIMULATE_CALLER_FILE;
  const onServer = file.startsWith("src/server/");
  const visit = (n: ts.Node) => {
    // Ways to reach a method without writing its name: Reflect.*, and element access with a key
    // that is not a literal on a snapshot-like name. (The run-time capability check in
    // chain-rpc.ts is the real barrier; these only stop the obvious routes early.)
    if (ts.isIdentifier(n) && n.text === "Reflect" && onServer && !isDefinitionFile) {
      problems.push("Reflect is not allowed near the snapshot (a method reached without its name)");
    }
    if (
      onServer &&
      ts.isElementAccessExpression(n) &&
      ts.isIdentifier(n.expression) &&
      /^(snap|snapshot)$/i.test(n.expression.text) &&
      !ts.isStringLiteralLike(n.argumentExpression)
    ) {
      problems.push("computed access on a chain snapshot (a method reached without its name)");
    }
    if (
      onServer &&
      (ts.isSpreadAssignment(n) || ts.isSpreadElement(n)) &&
      ts.isIdentifier(n.expression) &&
      /^(snap|snapshot)$/i.test(n.expression.text)
    ) {
      problems.push("spread of a chain snapshot (a method copied without its name)");
    }
    const named =
      (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && n.text === SIMULATE_NAME ? n : null;
    if (named) {
      const parent = named.parent;
      const isDefinition =
        isDefinitionFile &&
        parent.kind !== ts.SyntaxKind.CallExpression &&
        ((ts.isMethodSignature(parent) && parent.name === named) ||
          (ts.isMethodDeclaration(parent) && parent.name === named) ||
          (ts.isPropertySignature(parent) && parent.name === named));
      const isTheCall =
        isCallerFile &&
        ts.isPropertyAccessExpression(parent) &&
        parent.name === named &&
        ts.isCallExpression(parent.parent) &&
        parent.parent.expression === parent;
      if (!isDefinition && !isTheCall) {
        problems.push(`"${SIMULATE_NAME}" used outside its definition or ${SIMULATE_CALLER_FILE}`);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return problems;
}

/**
 * Only `swap.ts` may call `sealSimulation`, the one function that mints a `VerifiedSimulation`
 * (the capability the chain reader's funded `eth_call` requires). It is declared in exactly one
 * place (`swap-encode.ts`) and called, by plain name, in exactly one (`swap.ts`), and there only in
 * the pinned shape described at `sealCallIsPinned` (a `const` statement directly in the body of the
 * engine's nested `simulateQuoted`, with the engine's own `sender`). Any other mention
 * in application code (a call, an alias, a property access, a string key, a re-export) is a
 * violation, and so is reaching `swap-encode` as a whole module (namespace import, `export *`,
 * dynamic `import()` or `require`), which would hide the name. Tests and `__testing__` fakes are
 * not scanned (they are never part of the app; see `testingImportViolations`).
 */
export const SEAL_NAME = "sealSimulation";
export const SEAL_DEFINITION_FILE = "src/server/trade/swap-encode.ts";
export const SEAL_CALLER_FILE = "src/server/trade/swap.ts";

/**
 * Whether a module specifier resolves to swap-encode, whatever its spelling: an extension
 * (`.ts`, `.js`, `.mjs`, ...), a query or hash suffix, trailing slashes, or an `index` file in a
 * `swap-encode` folder. Compared on the resolved basename, case-insensitively.
 */
export function isSwapEncodeSpecifier(spec: string): boolean {
  let s = spec.split(/[?#]/)[0].replace(/\\/g, "/").replace(/\/+$/, "");
  s = s.replace(/\.(?:[cm]?[jt]sx?|d\.ts)$/i, "");
  s = s.replace(/\/index$/i, "");
  s = s.replace(/\/+$/, "");
  const base = s.slice(s.lastIndexOf("/") + 1);
  return base.toLowerCase() === "swap-encode";
}

const hasModifier = (n: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === kind);

/** Names a declaration in `fn` introduces for `name` (variables, destructuring, parameters, ...). */
function declarationsOf(fn: ts.Node, name: string): ts.Node[] {
  const found: ts.Node[] = [];
  const visitDecl = (n: ts.Node) => {
    const declared =
      (ts.isVariableDeclaration(n) ||
        ts.isBindingElement(n) ||
        ts.isParameter(n) ||
        ts.isFunctionDeclaration(n) ||
        ts.isClassDeclaration(n) ||
        ts.isEnumDeclaration(n)) &&
      n.name !== undefined &&
      ts.isIdentifier(n.name) &&
      n.name.text === name;
    if (declared) found.push(n);
    ts.forEachChild(n, visitDecl);
  };
  ts.forEachChild(fn, visitDecl);
  return found;
}

/**
 * The pinned shape of a `sealSimulation` call in swap.ts. All of these must hold:
 *  - the call is `sealSimulation(sender, x, y)`, exactly three arguments, `sender` first
 *  - it is the whole initialiser of a `const` with a plain name, in a statement that is not exported
 *  - that statement is a DIRECT statement of the body of a function declaration named
 *    `simulateQuoted` (so not in a nested block, arrow, function expression, method, accessor,
 *    constructor, class or static block)
 *  - `simulateQuoted` is not exported and is a direct statement of the body of the top-level
 *    function declaration `createSwapEngine` (so a module-level or exported `simulateQuoted`
 *    wrapper does not qualify)
 *  - inside `simulateQuoted`, `sender` is declared exactly once, as `const { sender } = request;`
 *    directly in its body (no parameter, inner variable or other declaration can shadow it)
 */
function sealCallIsPinned(call: ts.CallExpression): boolean {
  const first = call.arguments[0];
  if (call.arguments.length !== 3 || !first || !ts.isIdentifier(first) || first.text !== "sender") {
    return false;
  }
  const decl = call.parent;
  if (!ts.isVariableDeclaration(decl) || decl.initializer !== call || !ts.isIdentifier(decl.name)) {
    return false;
  }
  const list = decl.parent;
  if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const)) return false;
  const stmt = list.parent;
  if (!ts.isVariableStatement(stmt) || hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) return false;
  const body = stmt.parent;
  const fn = body.parent;
  if (
    !ts.isBlock(body) ||
    !fn ||
    !ts.isFunctionDeclaration(fn) ||
    fn.body !== body ||
    fn.name?.text !== "simulateQuoted" ||
    hasModifier(fn, ts.SyntaxKind.ExportKeyword) ||
    hasModifier(fn, ts.SyntaxKind.DefaultKeyword)
  ) {
    return false;
  }
  const outerBody = fn.parent;
  const engine = outerBody?.parent;
  if (
    !ts.isBlock(outerBody) ||
    !engine ||
    !ts.isFunctionDeclaration(engine) ||
    engine.body !== outerBody ||
    engine.name?.text !== "createSwapEngine" ||
    !ts.isSourceFile(engine.parent)
  ) {
    return false;
  }
  // `sender` must mean exactly the engine's own request sender.
  const senders = declarationsOf(fn, "sender");
  if (senders.length !== 1) return false;
  const only = senders[0];
  if (!ts.isBindingElement(only) || only.propertyName !== undefined || only.initializer) {
    return false;
  }
  const pattern = only.parent;
  const senderDecl = pattern.parent;
  const senderList = senderDecl?.parent;
  return (
    ts.isObjectBindingPattern(pattern) &&
    ts.isVariableDeclaration(senderDecl) &&
    senderDecl.initializer !== undefined &&
    ts.isIdentifier(senderDecl.initializer) &&
    senderDecl.initializer.text === "request" &&
    ts.isVariableDeclarationList(senderList) &&
    (senderList.flags & ts.NodeFlags.Const) !== 0 &&
    senderList.parent?.parent === body
  );
}

/** A function declaration that is a direct statement of the body of module-level `createSwapEngine`. */
function isDirectEngineFunction(fn: ts.Node, name: string): fn is ts.FunctionDeclaration {
  if (!ts.isFunctionDeclaration(fn) || fn.name?.text !== name) return false;
  // The only node of a function declaration that can hold a function declaration is its body
  // block, so "grandparent is createSwapEngine" already means "direct statement of its body".
  const engine = fn.parent?.parent;
  return (
    engine !== undefined &&
    ts.isFunctionDeclaration(engine) &&
    engine.name?.text === "createSwapEngine" &&
    ts.isSourceFile(engine.parent) &&
    !hasModifier(fn, ts.SyntaxKind.ExportKeyword)
  );
}

export const QUOTED_NAME = "simulateQuoted";

/**
 * `simulateQuoted` is the only place a `VerifiedSimulation` is minted, so the function itself must
 * not escape the engine either. In swap.ts every mention of the name (identifier or string) must be
 * one of exactly two shapes:
 *  - the name of the one function declaration `simulateQuoted` that is a direct statement of the
 *    body of module-level `createSwapEngine` (not exported); a second declaration is a violation
 *  - the callee of a call that is the whole expression of a `return` statement that is a direct
 *    statement of the body of the function declaration `simulate`, itself a direct statement of
 *    the body of `createSwapEngine`
 * So returning it (`return { simulateQuoted }`, `return simulateQuoted`), exporting it, aliasing it,
 * putting it in an object or array, passing it as an argument, `.call`/`.bind`, a shadowing
 * parameter or variable, or a call anywhere else is a violation.
 */
function quotedMentionViolations(sf: ts.SourceFile): string[] {
  const problems: string[] = [];
  let declarations = 0;
  visit(sf, (n) => {
    if (!(ts.isIdentifier(n) || ts.isStringLiteralLike(n)) || n.text !== QUOTED_NAME) return;
    const parent = n.parent;
    if (
      ts.isFunctionDeclaration(parent) &&
      parent.name === n &&
      isDirectEngineFunction(parent, QUOTED_NAME)
    ) {
      declarations += 1;
      if (declarations > 1) problems.push(`a second "${QUOTED_NAME}" declaration`);
      return;
    }
    const call = parent;
    const ret = call?.parent;
    const body = ret?.parent;
    // A return's only child is its expression, so these parent links already pin "the callee of
    // the whole returned expression, directly in simulate's body".
    const approvedCall =
      ts.isCallExpression(call) &&
      call.expression === n &&
      ts.isReturnStatement(ret) &&
      body?.parent !== undefined &&
      isDirectEngineFunction(body.parent, "simulate");
    if (!approvedCall) {
      problems.push(`"${QUOTED_NAME}" used outside its declaration or the one call in simulate`);
    }
  });
  return problems;
}

export function sealSimulationViolations(code: string, file: string): string[] {
  const problems: string[] = [];
  const sf = parse(code, file);
  const isDefinitionFile = file === SEAL_DEFINITION_FILE;
  const isCallerFile = file === SEAL_CALLER_FILE;
  if (isCallerFile) problems.push(...quotedMentionViolations(sf));
  visit(sf, (n) => {
    if ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && n.text === SEAL_NAME) {
      const parent = n.parent;
      const isDeclaration =
        isDefinitionFile && ts.isFunctionDeclaration(parent) && parent.name === n;
      const isImport = isCallerFile && ts.isImportSpecifier(parent) && ts.isIdentifier(n);
      // The call must sit directly in a `const` initialiser inside the engine's `simulateQuoted`,
      // with the engine's own `sender` as the first argument: no wrapper, export, return or
      // forwarding of the capability from swap.ts.
      const isCall =
        isCallerFile &&
        ts.isCallExpression(parent) &&
        parent.expression === n &&
        sealCallIsPinned(parent);
      if (!isDeclaration && !isImport && !isCall) {
        problems.push(
          `"${SEAL_NAME}" used outside its declaration or a plain call in ${SEAL_CALLER_FILE}`,
        );
      }
    }
    // The module as a whole: a namespace import, `export *`, `import()` or `require` of
    // swap-encode would reach the function without writing its name.
    const spec = (e: ts.Expression | undefined) =>
      e !== undefined && ts.isStringLiteralLike(e) && isSwapEncodeSpecifier(e.text);
    if (
      ts.isImportDeclaration(n) &&
      spec(n.moduleSpecifier) &&
      n.importClause?.namedBindings &&
      ts.isNamespaceImport(n.importClause.namedBindings)
    ) {
      problems.push("namespace import of swap-encode");
    }
    if (ts.isExportDeclaration(n) && spec(n.moduleSpecifier) && !n.exportClause) {
      problems.push("export * from swap-encode");
    }
    if (
      ts.isImportEqualsDeclaration(n) &&
      ts.isExternalModuleReference(n.moduleReference) &&
      spec(n.moduleReference.expression)
    ) {
      problems.push("import = require of swap-encode");
    }
    if (
      ts.isCallExpression(n) &&
      (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(n.expression) && n.expression.text === "require")) &&
      spec(n.arguments[0])
    ) {
      problems.push("dynamic import or require of swap-encode");
    }
  });
  return problems;
}

/**
 * Application code never imports anything from a `__testing__` folder (the fakes and the test
 * minting helper `sealedBuy` live there). Catches static imports, `export ... from`, `import()` and
 * `require` of a literal specifier; a non-literal specifier is already refused by the dynamic-import
 * guard, and the real-tree test also refuses the text anywhere in non-test source.
 */
export function testingImportViolations(code: string, file: string): string[] {
  return importSpecifiers(parse(code, file))
    .filter((spec) => /(^|[\\/])__testing__([\\/]|$)/.test(spec))
    .map((spec) => `imports ${spec}`);
}

/**
 * Bodycount files that may make outbound requests: the AI Gateway client, Clanker's launch
 * prepare call (both server-only, fixed hosts), and the browser modules that call this app's own
 * same-origin launch and creator APIs.
 */
export const BODYCOUNT_FETCH_FILES: readonly string[] = [
  "src/server/launch/ai.ts",
  "src/server/launch/prepare.ts",
  "src/lib/launch/client.ts",
  // Solana side (owner decision 29 Dec 2026): the browser's same-origin calls to /api/sol/*, the
  // server's SOL/USD price from Coinbase's public spot API, and a coin's picture from Bodycount's
  // own Blob host only (checked in media.ts). Solana RPC calls go through @solana/kit.
  "src/lib/solana-wallet/api.ts",
  "src/server/solana/service.ts",
  "src/server/solana/media.ts",
];
