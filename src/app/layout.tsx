import type { Metadata } from "next";
import { Anton, Inter } from "next/font/google";
import { connection } from "next/server";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { ForkChainProvider } from "@/components/wallet/fork-mode";
import { validForkChainId } from "@/lib/wallet/fork-chain";
import { SITE } from "@/lib/site";
import { isFixtureMode } from "@/server/providers/fixture-mode";
import { getBuyMode } from "@/server/trade";
import "./globals.css";

/**
 * Bodycount's two typefaces, self-hosted by Next.js at build time (no request to Google from a
 * visitor's browser). Anton is for numbers, coin names, buttons and headlines; Inter for the rest.
 */
const anton = Anton({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-anton",
  display: "swap",
});
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  metadataBase: new URL(SITE.url),
  title: { default: `${SITE.name} · ${SITE.tagline}`, template: `%s · ${SITE.name}` },
  description: SITE.description,
  applicationName: SITE.name,
  appleWebApp: { title: SITE.name },
  openGraph: { siteName: SITE.name, title: SITE.name, description: SITE.description },
  // Coin pages and Most Wanted draw their own share card (opengraph-image.tsx); show it large.
  twitter: { card: "summary_large_image" },
};

// Allow a blocking, per-request render for the whole app (see comment below).
export const instant = false;

/**
 * Rendering per request is required so the CSP nonce from `src/proxy.ts` can be applied to
 * Next.js's inline scripts. Statically prerendered pages cannot carry a per-request nonce.
 */
export default async function RootLayout({ children }: LayoutProps<"/">) {
  await connection();
  // Fork mode (a local fork, never production; see src/server/trade/fork.ts) and mainnet trading
  // (src/server/trade/mainnet.ts) only change how the header and the wallet notices describe the
  // wallet's network. Neither enables anything by itself here.
  const tradeMode = getBuyMode();
  const forkChainId = tradeMode?.network === "fork" ? validForkChainId(tradeMode.chainId) : null;
  const mainnetTrading = tradeMode?.network === "base";
  return (
    <html lang="en" className={`${anton.variable} ${inter.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        {isFixtureMode() && (
          <p
            role="status"
            className="bg-amber-400 px-4 py-1 text-center text-sm font-medium text-zinc-950"
          >
            Test mode: showing recorded fixture data, not live market data.
          </p>
        )}
        <ForkChainProvider chainId={forkChainId} mainnetTrading={mainnetTrading}>
          <SiteHeader forkChainId={forkChainId} mainnetTrading={mainnetTrading} />
          <main className="mx-auto w-full max-w-7xl flex-1 px-4 pt-6 pb-24 sm:pt-8 lg:pb-12">
            {children}
          </main>
        </ForkChainProvider>
        <SiteFooter />
      </body>
    </html>
  );
}
