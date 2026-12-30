import { LogoMark } from "@/components/brand/logo";
import { Disclaimer } from "./disclaimer";
import { solanaPageState } from "@/server/solana/page-state";

export function SiteFooter() {
  return (
    <footer className="border-ink-800 mt-auto border-t">
      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 pt-6 pb-36 md:flex-row md:items-start md:justify-between md:pb-6">
        <div className="flex items-center gap-2 text-sm text-zinc-400">
          <LogoMark className="h-6 w-6" />
          {solanaPageState() === "ready" || solanaPageState() === "ready_no_storage" ? (
            <span>
              Base launches go through Clanker and Solana launches through Meteora&apos;s launch
              curve. Base market data from Clanker&apos;s public API; Solana figures read from
              Solana itself; fees and balances read from the chain and your wallet.
            </span>
          ) : (
            <span>
              Launches go through Clanker on Base. Market data from Clanker&apos;s public API;
              quotes, fees and balances read from Base and your wallet.
            </span>
          )}
        </div>
        <div className="md:max-w-xl md:text-right">
          <Disclaimer />
        </div>
      </div>
    </footer>
  );
}
