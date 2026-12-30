"use client";

import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { createWalletController, type WalletController } from "@/lib/wallet/controller";
import type { WalletWindow } from "@/lib/wallet/discovery";

let shared: WalletController | null = null;

/**
 * The one controller for this page. On the server it is inert (no window), so rendering never
 * touches a wallet; in the browser it is created on first use and lives as long as the page.
 */
export function getWalletController(): WalletController {
  shared ??= createWalletController(
    typeof window === "undefined" ? undefined : (window as unknown as WalletWindow),
  );
  return shared;
}

/** Tests (and nothing else) provide their own controller. */
export const WalletContext = createContext<WalletController | null>(null);

export function useWallet() {
  const controller = useContext(WalletContext) ?? getWalletController();
  // The server snapshot is "disconnected, no wallets", which is also the first client render, so
  // hydration always matches; wallets appear after the effect below starts discovery.
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot,
  );
  useEffect(() => controller.start(), [controller]);
  return { snapshot, controller };
}
