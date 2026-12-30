import "server-only";

import type { TokenProvider } from "./types";
import { createFixtureFetch } from "./clanker/fixture-fetch";
import { createClankerHttp } from "./clanker/http";
import { createClankerProvider } from "./clanker/provider";
import { isFixtureMode } from "./fixture-mode";

let provider: TokenProvider | undefined;

/** The one shared provider (and so one set of bounded caches) per server process. */
export function getTokenProvider(): TokenProvider {
  provider ??= isFixtureMode()
    ? createClankerProvider(createClankerHttp({ fetch: createFixtureFetch() }))
    : createClankerProvider();
  return provider;
}
