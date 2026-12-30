import "server-only";

/** Current time for display ages. Kept out of components, which React requires to be pure. */
export function currentTimeMs(): number {
  return Date.now();
}
