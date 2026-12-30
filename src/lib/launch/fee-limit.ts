import { formatEthWei } from "@/lib/eth";
import { MAX_LAUNCH_VALUE_WEI } from "./pinned";

/** The note shown when a launch is blocked because Clanker asks for more than the fee limit. */
export function launchFeeTooHighText(detail: string | undefined): string {
  const limit = `${formatEthWei(MAX_LAUNCH_VALUE_WEI.toString())} ETH (about $0.20)`;
  const required =
    detail && /^[0-9]{1,30}$/.test(detail) ? `${formatEthWei(detail)} ETH` : "more than that";
  return `Launch blocked: Clanker currently asks for a launch fee of ${required}, above Bodycount's limit of ${limit}. Nothing was sent.`;
}
