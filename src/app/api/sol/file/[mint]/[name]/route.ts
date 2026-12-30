import { connection } from "next/server";
import { protectedGet } from "@/server/security/api";
import { FILE_PATH, solanaCoinStore } from "@/server/solana/storage";

/**
 * A Bodycount Solana coin's logo or metadata file, as named in the coin's on-chain metadata.
 * Public on purpose: wallets, Jupiter and explorers read it from their own sites. 404 for anything
 * else. Served whether or not this deployment has Solana launches switched on, so links already on
 * chain keep working.
 */
export const GET = protectedGet(
  async (request) => {
    await connection();
    const parts = new URL(request.url).pathname.split("/");
    const path = `solana/${parts.at(-2) ?? ""}/${parts.at(-1) ?? ""}`;
    const store = solanaCoinStore();
    if (!store || !FILE_PATH.test(path)) return new Response(null, { status: 404 });
    const file = await store.get(path);
    if (!file) return new Response(null, { status: 404 });
    return new Response(new Blob([file.bytes as BlobPart]), {
      headers: {
        "Content-Type": file.type,
        "Cache-Control": "public, max-age=31536000, immutable",
        "Access-Control-Allow-Origin": "*",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  },
  { limit: 600, windowMs: 60_000 },
);
