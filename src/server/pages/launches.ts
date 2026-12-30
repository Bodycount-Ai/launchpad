import "server-only";

import { parseBoundedInt } from "@/lib/validation";
import { getTokenProvider } from "@/server/providers";
import {
  MAX_OFFSET,
  PLATFORM_PAGE_SIZE,
  type PlatformLaunchPage,
  type ProviderResult,
} from "@/server/providers/types";
import type { PageAccess } from "@/server/security/page-guard";

export { MAX_OFFSET as MAX_LAUNCHES_OFFSET, PLATFORM_PAGE_SIZE as LAUNCHES_PAGE_SIZE };

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * The Launches page takes one optional parameter, `offset`: source rows to skip, a multiple of the
 * page size, written in one spelling only (so links cannot multiply cache keys).
 */
export function parseLaunchesQuery(sp: SearchParams): { ok: true; offset: number } | { ok: false } {
  for (const [key, v] of Object.entries(sp)) {
    if (key !== "offset" || typeof v !== "string") return { ok: false };
  }
  if (!sp.offset) return { ok: true, offset: 0 };
  const n = parseBoundedInt(sp.offset as string, 0, MAX_OFFSET);
  if (n === null || n % PLATFORM_PAGE_SIZE !== 0 || String(n) !== sp.offset) return { ok: false };
  return { ok: true, offset: n };
}

export function launchesHref(offset: number): string {
  return offset > 0 ? `/launches?offset=${offset}` : "/launches";
}

/** Requires proof of passing the page guard: see page-guard.ts. */
export async function loadLaunches(
  _access: PageAccess,
  offset: number,
): Promise<ProviderResult<PlatformLaunchPage>> {
  void _access;
  return getTokenProvider().listBodycountLaunches(offset);
}
