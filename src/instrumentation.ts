/**
 * Runs once when the server starts, before it serves any request. A configuration that must never
 * reach production stops the server here instead of failing later, request by request.
 */
export async function register() {
  const { enforceStartupConfig } = await import("@/server/startup");
  enforceStartupConfig();
}
