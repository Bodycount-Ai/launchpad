import "server-only";

import { encodeAbiParameters, keccak256 } from "viem";
import type { TradePoolKey } from "@/lib/trade/types";
import { V5_POOL_FEE, V5_TICK_SPACING } from "./registry";

/**
 * Uniswap v4 identifies a pool by `keccak256(abi.encode(PoolKey))`, where PoolKey is
 * (currency0, currency1, fee, tickSpacing, hooks) and currency0 is the numerically lower address
 * (native ETH is address(0), so it is always currency0). Clanker v5 builds its keys with a static
 * fee of 0 and tick spacing 200 (`TaxLaunchOperations.sol:194`, Sourcify-verified), which is why
 * this function takes no fee or spacing: they are constants of the supported pool type.
 *
 * This is the ONLY place a pool id is computed. A pool id from the Clanker API, a URL or a wallet
 * is never used in its place; the API's value is at most compared against this one.
 */
export function buildPoolKey(params: {
  tokenA: `0x${string}`;
  tokenB: `0x${string}`;
  hooks: `0x${string}`;
}): TradePoolKey {
  const a = params.tokenA.toLowerCase() as `0x${string}`;
  const b = params.tokenB.toLowerCase() as `0x${string}`;
  if (a === b) throw new Error("identical currencies");
  const [currency0, currency1] = BigInt(a) < BigInt(b) ? [a, b] : [b, a];
  return {
    currency0,
    currency1,
    fee: V5_POOL_FEE,
    tickSpacing: V5_TICK_SPACING,
    hooks: params.hooks.toLowerCase() as `0x${string}`,
  };
}

export function computePoolId(key: TradePoolKey): `0x${string}` {
  return keccak256(
    encodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            { name: "currency0", type: "address" },
            { name: "currency1", type: "address" },
            { name: "fee", type: "uint24" },
            { name: "tickSpacing", type: "int24" },
            { name: "hooks", type: "address" },
          ],
        },
      ],
      [key],
    ),
  );
}
