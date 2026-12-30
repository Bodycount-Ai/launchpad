import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Security rules: see docs/SECURITY.md
    rules: {
      "react/no-danger": "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-script-url": "error",
      "react/jsx-no-target-blank": ["error", { enforceDynamicLinks: "always" }],
      // Styling policy (docs/SECURITY.md): our CSP blocks inline style="" attributes, so a
      // `style` prop silently fails in browsers. Use Tailwind classes instead.
      "react/forbid-dom-props": ["error", { forbid: ["style"] }],
      "react/forbid-component-props": ["error", { forbid: ["style"] }],
    },
  },
  {
    // Tests contain deliberate attack strings (e.g. "javascript:...") as test data.
    files: ["**/*.test.ts", "**/*.test.tsx", "e2e/**/*.ts"],
    rules: { "no-script-url": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Cloudflare build output (npm run build:cloudflare) and wrangler state.
    ".open-next/**",
    ".wrangler/**",
  ]),
]);

export default eslintConfig;
