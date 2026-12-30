import { describe, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { solanaCoinLinks } from "./media";
import type { Address } from "@solana/kit";
import type { CoinStore } from "./storage";

const ORIGIN = "https://www.bodycountai.lol";
const MINT = "So11111111111111111111111111111111111111112" as Address;

function storeWith(meta: unknown): CoinStore {
  const bytes = new TextEncoder().encode(JSON.stringify(meta));
  return {
    origin: ORIGIN,
    put: async () => "",
    get: async (path) =>
      path === `solana/${MINT}/metadata.json` ? { bytes, type: "application/json" } : null,
  };
}

const uri = `${ORIGIN}/api/sol/file/${MINT}/metadata.json`;

describe("solanaCoinLinks", () => {
  test("keeps only safe https links, each on its own site", async () => {
    const links = await solanaCoinLinks(
      { mint: MINT, uri },
      storeWith({
        extensions: {
          website: "https://bodycount.example.com",
          twitter: "https://evil.example/x",
          telegram: "javascript:alert(1)",
          github: "https://github.com/someone/repo",
        },
      }),
    );
    expect(links).toEqual({
      website: "https://bodycount.example.com/",
      x: null,
      telegram: null,
      github: "https://github.com/someone/repo",
    });
  });

  test("a coin without links, or without a stored file, shows none", async () => {
    expect(await solanaCoinLinks({ mint: MINT, uri }, storeWith({ name: "x" }))).toEqual({
      website: null,
      x: null,
      telegram: null,
      github: null,
    });
    expect(await solanaCoinLinks({ mint: MINT, uri }, null)).toBeNull();
    expect(
      await solanaCoinLinks({ mint: MINT, uri: "https://elsewhere.example/m.json" }, storeWith({})),
    ).toBeNull();
  });
});
