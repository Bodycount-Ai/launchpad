import { connection } from "next/server";
import { LAUNCH_LIMITS } from "@/lib/launch/types";
import { sanitizeDisplayText } from "@/lib/sanitize";
import { aiCredential, aiCredentialSource, generateConcept } from "@/server/launch/ai";
import { protectedPost } from "@/server/security/api";

/**
 * An AI-written launch concept from a short idea. POST (it costs an AI call), same-origin JSON only.
 *   200 { data: LaunchConcept, generatedBy: "ai" }
 *   400 { error: "invalid_request" }    503 { error: "ai_off" | "ai_unavailable" | "ai_unusable" }
 */
export const POST = protectedPost(
  async (request, body) => {
    await connection();
    const idea = sanitizeDisplayText(
      (body as { idea?: unknown }).idea,
      LAUNCH_LIMITS.promptMax,
    ).trim();
    if (idea.length < 3) return Response.json({ error: "invalid_request" }, { status: 400 });
    const credential = aiCredential(request);
    if (!credential) {
      console.warn(`AI: no usable credential (${aiCredentialSource(request)})`);
      return Response.json({ error: "ai_off" }, { status: 503 });
    }
    const result = await generateConcept(credential, idea);
    if (!result.ok) {
      console.warn(`AI call refused or failed (credential: ${aiCredentialSource(request)})`);
      return Response.json(
        { error: result.failure, ...(result.detail ? { detail: result.detail } : {}) },
        { status: result.failure === "ai_refused" ? 422 : 503 },
      );
    }
    return Response.json({ data: result.concept, generatedBy: "ai" });
  },
  { limit: 12, windowMs: 10 * 60_000 },
);
