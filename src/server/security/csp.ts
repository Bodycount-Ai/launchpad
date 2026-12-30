/**
 * Content-Security-Policy builder. Pure function so it can be unit-tested.
 *
 * - Scripts: only same-origin files and scripts carrying this request's nonce
 *   ('strict-dynamic' lets those trusted scripts load their own chunks).
 * - Styles: stylesheets and <style> tags only. Inline `style="..."` attributes are blocked by
 *   design; see docs/SECURITY.md ("Styling policy").
 * - Images: same origin, plus token logos from the exact hosts in `TOKEN_IMAGE_HOSTS`
 *   (src/lib/token-image.ts), https only. No other third-party origins are allowed anywhere.
 * - No framing (clickjacking), no plugins, no <base> hijacking, forms post to self only.
 */
import { TOKEN_IMAGE_HOSTS } from "@/lib/token-image";

const NONCE_FORMAT = /^[A-Za-z0-9+/_=-]{8,128}$/;

export function buildCsp({ nonce, isDev }: { nonce: string; isDev: boolean }): string {
  // The nonce is interpolated into a header. Refuse anything that could add directives.
  if (!NONCE_FORMAT.test(nonce)) throw new Error("Invalid CSP nonce");

  const directives = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    `img-src 'self' data: blob: ${TOKEN_IMAGE_HOSTS.map((h) => `https://${h}`).join(" ")}`,
    `font-src 'self'`,
    `connect-src 'self'`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
    ...(isDev ? [] : [`upgrade-insecure-requests`]),
  ];
  return directives.join("; ");
}
