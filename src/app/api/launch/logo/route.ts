import { connection } from "next/server";
import { sanitizeDisplayText } from "@/lib/sanitize";
import { aiCredential, aiCredentialSource, generateLogo } from "@/server/launch/ai";
import { protectedPost } from "@/server/security/api";

/**
 * An AI-drawn logo for a concept. POST (it costs an image generation), same-origin JSON only.
 *   200 { data: { dataUrl }, generatedBy: "ai" }
 *   400 { error: "invalid_request" }    503 { error: "ai_off" | "ai_unavailable" | "ai_unusable" }
 */
export const POST = protectedPost(
  async (request, body) => {
    await connection();
    const prompt = sanitizeDisplayText((body as { prompt?: unknown }).prompt, 400).trim();
    if (prompt.length < 3) return Response.json({ error: "invalid_request" }, { status: 400 });
    const credential = aiCredential(request);
    if (!credential) {
      console.warn(`AI: no usable credential (${aiCredentialSource(request)})`);
      return Response.json({ error: "ai_off" }, { status: 503 });
    }
    const result = await generateLogo(credential, prompt);
    if (!result.ok) {
      console.warn(`AI call refused or failed (credential: ${aiCredentialSource(request)})`);
      return Response.json(
        { error: result.failure, ...(result.detail ? { detail: result.detail } : {}) },
        { status: result.failure === "ai_refused" ? 422 : 503 },
      );
    }
    return Response.json({ data: { dataUrl: result.dataUrl }, generatedBy: "ai" });
  },
  { limit: 6, windowMs: 10 * 60_000 },
);
