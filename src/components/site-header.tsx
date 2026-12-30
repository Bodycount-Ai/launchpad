import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { HeaderWallet } from "@/components/header-wallet";

const navLink =
  "shrink-0 rounded-md px-2 py-1 text-xs font-semibold tracking-wide text-zinc-300 uppercase hover:bg-ink-800 hover:text-zinc-50 md:text-sm";

export function SiteHeader({
  forkChainId = null,
  mainnetTrading = false,
}: {
  forkChainId?: number | null;
  mainnetTrading?: boolean;
}) {
  const links = (
    <>
      <Link href="/" prefetch={false} className={navLink}>
        Lineup
      </Link>
      <Link href="/most-wanted" prefetch={false} className={navLink}>
        Most Wanted
      </Link>
      <Link href="/launches" prefetch={false} className={navLink}>
        Launched here
      </Link>
      <Link href="/creator" prefetch={false} className={navLink}>
        Your cut
      </Link>
      <Link href="/account" prefetch={false} className={navLink}>
        Account
      </Link>
    </>
  );
  return (
    <header className="bg-ink-950 border-ink-800 z-30 border-b md:sticky md:top-0">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-6">
          <Link href="/" aria-label="Bodycount AI home" className="shrink-0">
            <Logo />
          </Link>
          <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
            {links}
            <Link
              href="/launch"
              prefetch={false}
              className="bg-accent font-display ml-1 rounded-lg px-3 py-1 text-base tracking-wide text-zinc-50 uppercase hover:brightness-110"
            >
              Drop one
            </Link>
          </nav>
        </div>
        <div className="flex items-center gap-2">
          <HeaderWallet forkChainId={forkChainId} mainnetTrading={mainnetTrading} />
        </div>
      </div>
      <nav
        aria-label="Main (phone)"
        className="border-ink-800 flex items-center gap-1 overflow-x-auto border-t px-2 py-1 md:hidden"
      >
        {links}
        <Link
          href="/launch"
          prefetch={false}
          className="bg-accent font-display ml-auto shrink-0 rounded-md px-2.5 py-0.5 text-sm tracking-wide text-zinc-50 uppercase"
        >
          Drop one
        </Link>
      </nav>
    </header>
  );
}
