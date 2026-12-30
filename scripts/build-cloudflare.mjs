// Builds Bodycount AI for Cloudflare Workers (OpenNext) into .open-next/.
//   npm run build:cloudflare
//
// Cloudflare can't run Next's Cache Components yet (renders hang there), so this build turns them
// off (BODYCOUNT_CLOUDFLARE=1, read in next.config.ts). Without them Next refuses the layout's
// `instant` setting, so for the length of the build the layout asks for a per-request render with
// `dynamic = "force-dynamic"` instead, which is the same behaviour. The file is put back afterwards.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const LAYOUT = new URL("../src/app/layout.tsx", import.meta.url);
const FROM = "export const instant = false;";
const TO = 'export const dynamic = "force-dynamic";';

const original = readFileSync(LAYOUT, "utf8");
if (original.split(FROM).length !== 2) {
  throw new Error(`src/app/layout.tsx must contain exactly one line: ${FROM}`);
}
writeFileSync(LAYOUT, original.replace(FROM, TO));
try {
  execFileSync("npx", ["opennextjs-cloudflare", "build"], {
    stdio: "inherit",
    env: { ...process.env, BODYCOUNT_CLOUDFLARE: "1", NEXT_TELEMETRY_DISABLED: "1" },
  });
} finally {
  writeFileSync(LAYOUT, original);
}
