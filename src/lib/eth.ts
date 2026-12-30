const WEI_PER_ETH = BigInt(10) ** BigInt(18);

/** Wei (a decimal string or bigint) as ETH, cut (not rounded) to `digits` decimals. */
export function formatEthWei(wei: string | bigint, digits = 6): string {
  const n = typeof wei === "bigint" ? wei : BigInt(wei);
  const whole = n / WEI_PER_ETH;
  const frac = (n % WEI_PER_ETH).toString().padStart(18, "0").slice(0, digits).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}
